/** T-939: the Play upload refuses anything that is not exactly the bundle we signed. */
import { describe, expect, it } from 'vitest';
import { type Fetch, PLAY_API, PLAY_UPLOAD, setTrack, uploadToInternal } from './play.ts';

const PKG = 'com.autopilotjobs.app';
const SHA = 'ab'.repeat(32);
const VC = 1040203;

interface Call {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
  readonly auth: string | null;
}

/** A fake Play API: answers by method and path, records every call. */
function fakePlay(
  upload: { versionCode: number; sha256: string } | 'fail' = { versionCode: VC, sha256: SHA },
) {
  const calls: Call[] = [];
  const fetch: Fetch = (url, init) => {
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    const body =
      typeof init.body === 'string'
        ? (JSON.parse(init.body) as unknown)
        : init.body === undefined
          ? undefined
          : 'bytes';
    calls.push({ method, url, body, auth: headers.get('authorization') });
    const json = (v: unknown, status = 200) =>
      Promise.resolve(new Response(JSON.stringify(v), { status }));
    if (method === 'POST' && url === `${PLAY_API}/${PKG}/edits`) return json({ id: 'e1' });
    if (url.startsWith(`${PLAY_UPLOAD}/${PKG}/edits/e1/bundles`))
      return upload === 'fail'
        ? json(
            { error: { message: 'APK specifies a version code that has already been used.' } },
            403,
          )
        : json(upload);
    if (method === 'PUT' && url === `${PLAY_API}/${PKG}/edits/e1/tracks/internal`) return json({});
    if (method === 'POST' && url === `${PLAY_API}/${PKG}/edits/e1:commit`)
      return json({ id: 'e1' });
    return json({ error: 'unexpected call' }, 404);
  };
  return { fetch, calls };
}

const input = (fetch: Fetch) => ({
  fetch,
  token: 'tok',
  packageName: PKG,
  bundle: new Uint8Array([1, 2, 3]),
  sha256: SHA,
  versionCode: VC,
});

describe('Play upload (T-939, AC 2)', () => {
  it('opens an edit, uploads, releases the version code to internal and commits, in that order', async () => {
    const play = fakePlay();
    await expect(uploadToInternal(input(play.fetch))).resolves.toEqual({
      versionCode: VC,
      sha256: SHA,
    });
    expect(play.calls.map((c) => `${c.method} ${c.url.replace(/^https:\/\/[^/]+/u, '')}`)).toEqual([
      `POST /androidpublisher/v3/applications/${PKG}/edits`,
      `POST /upload/androidpublisher/v3/applications/${PKG}/edits/e1/bundles?uploadType=media`,
      `PUT /androidpublisher/v3/applications/${PKG}/edits/e1/tracks/internal`,
      `POST /androidpublisher/v3/applications/${PKG}/edits/e1:commit`,
    ]);
    expect(play.calls[2]?.body).toEqual({
      track: 'internal',
      releases: [{ versionCodes: [String(VC)], status: 'completed' }],
    });
    expect(play.calls.every((c) => c.auth === 'Bearer tok')).toBe(true);
  });

  it('never commits when Play stored other bytes or read another version code', async () => {
    for (const stored of [
      { versionCode: VC, sha256: 'cd'.repeat(32) },
      { versionCode: VC + 1, sha256: SHA },
    ]) {
      const play = fakePlay(stored);
      await expect(uploadToInternal(input(play.fetch))).rejects.toThrow(/Play (stored|read)/u);
      expect(play.calls.some((c) => c.url.endsWith(':commit'))).toBe(false);
    }
  });

  it('stops on a refused upload and never commits', async () => {
    const play = fakePlay('fail');
    await expect(uploadToInternal(input(play.fetch))).rejects.toThrow(
      /upload the bundle: HTTP 403/u,
    );
    expect(play.calls.some((c) => c.url.endsWith(':commit'))).toBe(false);
  });

  it('refuses malformed inputs before calling Play at all', async () => {
    for (const bad of [
      { packageName: 'com.autopilotjobs.app/../x' },
      { sha256: 'AB' },
      { versionCode: 0 },
      { versionCode: 1.5 },
      { token: '' },
    ]) {
      const play = fakePlay();
      await expect(uploadToInternal({ ...input(play.fetch), ...bad })).rejects.toThrow();
      expect(play.calls).toEqual([]);
    }
  });

  it('a staged rollout must carry a fraction between 0 and 1, and only inProgress may', async () => {
    const play = fakePlay();
    const ctx = { fetch: play.fetch, token: 't', packageName: PKG };
    for (const r of [
      { versionCodes: ['1'], status: 'inProgress' as const },
      { versionCodes: ['1'], status: 'inProgress' as const, userFraction: 1 },
      { versionCodes: ['1'], status: 'completed' as const, userFraction: 0.5 },
    ])
      await expect(setTrack(ctx, 'e1', 'production', r)).rejects.toThrow();
    expect(play.calls).toEqual([]);
  });
});
