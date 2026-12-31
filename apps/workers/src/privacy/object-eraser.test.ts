/** T-701 part 1b: account deletion's S3 eraser removes every version, only under a user prefix. */
import {
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
  type ObjectIdentifier,
} from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { createS3GuestFiles, createS3ObjectEraser, UnsafePrefixError } from './object-eraser.js';

const USER = '0190f5a0-0000-7000-8000-000000000001';

/** An in-memory versioned bucket set that answers the two commands the eraser sends. */
function fakeS3(objects: Record<string, { key: string; version: string; marker?: boolean }[]>) {
  const deleted: { bucket: string; ids: ObjectIdentifier[] }[] = [];
  const pageSize = 2;
  const client = {
    send(cmd: unknown): Promise<unknown> {
      if (cmd instanceof ListObjectVersionsCommand) {
        const { Bucket = '', Prefix = '', KeyMarker } = cmd.input;
        const all = (objects[Bucket] ?? []).filter((o) => o.key.startsWith(Prefix));
        const start = KeyMarker === undefined ? 0 : Number(KeyMarker);
        const page = all.slice(start, start + pageSize);
        const more = start + pageSize < all.length;
        return Promise.resolve({
          Versions: page
            .filter((o) => !o.marker)
            .map((o) => ({ Key: o.key, VersionId: o.version })),
          DeleteMarkers: page
            .filter((o) => o.marker)
            .map((o) => ({ Key: o.key, VersionId: o.version })),
          IsTruncated: more,
          NextKeyMarker: more ? String(start + pageSize) : undefined,
          NextVersionIdMarker: more ? 'v' : undefined,
        });
      }
      if (cmd instanceof DeleteObjectsCommand) {
        deleted.push({ bucket: cmd.input.Bucket ?? '', ids: cmd.input.Delete?.Objects ?? [] });
        return Promise.resolve({ Errors: [] });
      }
      return Promise.reject(new Error('unexpected command'));
    },
  };
  return { client, deleted };
}

describe('S3 object eraser (account deletion)', () => {
  it('deletes every version and delete marker under the prefix, in each bucket', async () => {
    const s3 = fakeS3({
      docs: [
        { key: `users/${USER}/a.pdf`, version: '1' },
        { key: `users/${USER}/a.pdf`, version: '2' },
        { key: `users/${USER}/b.pdf`, version: '1', marker: true },
      ],
      quarantine: [{ key: `users/${USER}/c.pdf`, version: '9' }],
    });
    const eraser = createS3ObjectEraser({ client: s3.client, buckets: ['docs', 'quarantine'] });
    expect(await eraser.deleteByPrefix(`users/${USER}/`)).toBe(3);
    const ids = s3.deleted.flatMap((d) => d.ids.map((i) => `${d.bucket}:${i.Key}@${i.VersionId}`));
    expect(ids.sort()).toEqual([
      `docs:users/${USER}/a.pdf@1`,
      `docs:users/${USER}/a.pdf@2`,
      `docs:users/${USER}/b.pdf@1`,
      `quarantine:users/${USER}/c.pdf@9`,
    ]);
  });

  it('erases the review copies of an infected upload under review/users/<id>/', async () => {
    const s3 = fakeS3({ quarantine: [{ key: `review/users/${USER}/x.pdf`, version: '3' }] });
    const eraser = createS3ObjectEraser({ client: s3.client, buckets: ['docs', 'quarantine'] });
    expect(await eraser.deleteByPrefix(`review/users/${USER}/`)).toBe(1);
    expect(s3.deleted).toEqual([
      { bucket: 'quarantine', ids: [{ Key: `review/users/${USER}/x.pdf`, VersionId: '3' }] },
    ]);
  });

  it.each(['', 'users/', `users/${USER}`, 'stt/', `users/${USER}/../`, `other/${USER}/`])(
    'refuses a prefix that is not a user prefix: %j',
    async (prefix) => {
      const s3 = fakeS3({});
      const eraser = createS3ObjectEraser({ client: s3.client, buckets: ['docs'] });
      await expect(eraser.deleteByPrefix(prefix)).rejects.toThrow(UnsafePrefixError);
      expect(s3.deleted).toEqual([]);
    },
  );

  it('fails the step when S3 refuses part of a batch', async () => {
    const s3 = fakeS3({ docs: [{ key: `traces/${USER}/t.json`, version: '1' }] });
    const client = {
      send: (cmd: unknown) =>
        cmd instanceof DeleteObjectsCommand
          ? Promise.resolve({ Errors: [{ Key: 'x', Code: 'AccessDenied' }] })
          : s3.client.send(cmd),
    };
    const eraser = createS3ObjectEraser({ client, buckets: ['docs'] });
    await expect(eraser.deleteByPrefix(`traces/${USER}/`)).rejects.toThrow('S3 refused');
  });
});

describe('T-863 files of visitors without an account', () => {
  const GUEST = '0190f5a0-0000-4000-8000-000000000002';

  it('deletes every version for one visitor, and for all of them after a restore', async () => {
    const s3 = fakeS3({
      docs: [
        { key: `guests/${GUEST}/a`, version: '1' },
        { key: `guests/${GUEST}/a`, version: '2', marker: true },
        { key: `users/${USER}/b`, version: '1' },
      ],
      quarantine: [{ key: `guests/${USER}/c`, version: '7' }],
    });
    const files = createS3GuestFiles({ client: s3.client, buckets: ['docs', 'quarantine'] });
    expect(await files.erase(GUEST)).toBe(1);
    expect(s3.deleted.flatMap((d) => d.ids)).toHaveLength(2);
    expect(await files.eraseAll()).toBe(2);
    expect(s3.deleted.flatMap((d) => d.ids).some((i) => i.Key?.startsWith('users/'))).toBe(false);
  });

  it('refuses anything that is not a guest id', async () => {
    const files = createS3GuestFiles({ client: fakeS3({}).client, buckets: ['docs'] });
    for (const bad of ['', '..', 'users', `${GUEST}/../x`])
      await expect(files.erase(bad)).rejects.toThrow(UnsafePrefixError);
  });
});
