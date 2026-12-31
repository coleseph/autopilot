import { DeleteObjectsCommand, ListObjectVersionsCommand } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { createS3SharedFiles } from './shared-files.js';

const NOW = new Date('2026-12-31T12:00:00Z');
const OLD = new Date('2026-12-30T11:59:59Z');
const BEFORE = new Date('2026-12-30T12:00:00Z');
type Page = Record<string, unknown>;

/** A bucket that answers these pages in turn, and records what is deleted. */
function bucket(pages: Page[], errors: unknown[] = []) {
  const lists: unknown[] = [];
  const deleted: { Key?: string; VersionId?: string }[] = [];
  const send = vi.fn((command: unknown) => {
    if (command instanceof ListObjectVersionsCommand) {
      lists.push(command.input);
      return Promise.resolve(pages[lists.length - 1] ?? {});
    }
    if (!(command instanceof DeleteObjectsCommand)) throw new Error('unexpected call');
    deleted.push(...((command.input.Delete?.Objects ?? []) as typeof deleted));
    return Promise.resolve({ Errors: errors });
  });
  const files = createS3SharedFiles({ client: { send } as never, bucket: 'documents' });
  return { lists, deleted, files };
}
const all = (keys: readonly string[]) => Promise.resolve(new Set(keys));

describe('T-969: the stored files of shared copies', () => {
  it('deletes every old version of the files that no copy names, and only those', async () => {
    const asked: string[][] = [];
    const { files, deleted, lists } = bucket([
      {
        Versions: [
          { Key: 'shared/a', VersionId: '1', LastModified: OLD },
          { Key: 'shared/a', VersionId: '2', LastModified: OLD },
          { Key: 'shared/kept', VersionId: '1', LastModified: OLD },
        ],
        DeleteMarkers: [{ Key: 'shared/a', VersionId: '3', LastModified: OLD }],
      },
    ]);
    const n = await files.erase((keys) => {
      asked.push([...keys]);
      return Promise.resolve(new Set(['shared/a']));
    }, BEFORE);
    expect(n).toBe(3);
    expect(asked).toEqual([['shared/a', 'shared/kept']]);
    expect(deleted.map((d) => `${d.Key ?? ''}@${d.VersionId ?? ''}`)).toEqual([
      'shared/a@1',
      'shared/a@2',
      'shared/a@3',
    ]);
    expect(lists).toEqual([{ Bucket: 'documents', Prefix: 'shared/', MaxKeys: 1000 }]);
  });

  it('leaves alone what is young, has no date or lies elsewhere, and does not even ask', async () => {
    const { files, deleted } = bucket([
      {
        Versions: [
          { Key: 'shared/young', LastModified: NOW },
          { Key: 'shared/edge', LastModified: BEFORE },
          { Key: 'shared/undated' },
          { Key: 'users/x', LastModified: OLD },
        ],
      },
    ]);
    const ask = vi.fn(all);
    expect(await files.erase(ask, BEFORE)).toBe(0);
    expect(ask).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
  });

  it('walks every page', async () => {
    const page = (n: string, more: Page = {}) => ({
      Versions: [{ Key: `shared/${n}`, VersionId: n, LastModified: OLD }],
      ...more,
    });
    const { files, deleted, lists } = bucket([
      page('1', { IsTruncated: true, NextKeyMarker: 'shared/1', NextVersionIdMarker: '1' }),
      page('2'),
    ]);
    expect(await files.erase(all, BEFORE)).toBe(2);
    expect(deleted).toHaveLength(2);
    expect(lists[1]).toMatchObject({ KeyMarker: 'shared/1', VersionIdMarker: '1' });
  });

  it('fails when storage refuses a delete, so that the run is recorded as failed', async () => {
    const { files } = bucket(
      [{ Versions: [{ Key: 'shared/a', VersionId: '1', LastModified: OLD }] }],
      [{ Key: 'shared/a', Code: 'AccessDenied' }],
    );
    await expect(files.erase(all, BEFORE)).rejects.toThrow('refused part of the sweep');
  });
});
