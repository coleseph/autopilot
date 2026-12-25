/**
 * T-939 D5/D10: the Google Play Developer API calls the release pipeline makes, with nothing but
 * Node built-ins, so the signing and promote jobs run no npm package. `fetch` is injected for the
 * tests. Every response is parsed with a narrow shape check and anything unexpected throws.
 *
 * Upload (sign job): open an edit, upload the signed bundle, check that Play saw the same SHA-256
 * and version code we built, put it on the internal track, commit.
 * Promote (promote job, part 3b) moves an uploaded version code between tracks; it never uploads.
 */

export const PLAY_API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
export const PLAY_UPLOAD =
  'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications';

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export class PlayError extends Error {
  override readonly name = 'PlayError';
}

interface Ctx {
  readonly fetch: Fetch;
  readonly token: string;
  readonly packageName: string;
}

const PACKAGE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/u;
const SHA256 = /^[0-9a-f]{64}$/u;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function call(ctx: Ctx, url: string, init: RequestInit, what: string): Promise<unknown> {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${ctx.token}`);
  const res = await ctx.fetch(url, { ...init, headers });
  const text = await res.text();
  // Play's error body names the field at fault and carries no credential; the token is never echoed.
  if (!res.ok) throw new PlayError(`${what}: HTTP ${String(res.status)} ${text.slice(0, 500)}`);
  if (text === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PlayError(`${what}: the response is not JSON`);
  }
}

const base = (ctx: Ctx) => `${PLAY_API}/${ctx.packageName}`;

export async function openEdit(ctx: Ctx): Promise<string> {
  const r = await call(ctx, `${base(ctx)}/edits`, { method: 'POST' }, 'open an edit');
  if (!isRecord(r) || typeof r['id'] !== 'string' || r['id'] === '')
    throw new PlayError('open an edit: no edit id in the response');
  return r['id'];
}

export async function commitEdit(ctx: Ctx, editId: string): Promise<void> {
  await call(
    ctx,
    `${base(ctx)}/edits/${encodeURIComponent(editId)}:commit`,
    { method: 'POST' },
    'commit the edit',
  );
}

export interface Bundle {
  readonly versionCode: number;
  readonly sha256: string;
}

function toBundle(v: unknown, what: string): Bundle {
  if (!isRecord(v) || typeof v['versionCode'] !== 'number' || typeof v['sha256'] !== 'string')
    throw new PlayError(`${what}: the bundle has no version code or SHA-256`);
  return { versionCode: v['versionCode'], sha256: v['sha256'].toLowerCase() };
}

export async function listBundles(ctx: Ctx, editId: string): Promise<Bundle[]> {
  const r = await call(
    ctx,
    `${base(ctx)}/edits/${encodeURIComponent(editId)}/bundles`,
    { method: 'GET' },
    'list bundles',
  );
  const list = isRecord(r) ? r['bundles'] : undefined;
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new PlayError('list bundles: bundles is not a list');
  return list.map((b) => toBundle(b, 'list bundles'));
}

export type TrackStatus = 'completed' | 'inProgress' | 'halted' | 'draft';

export interface Release {
  readonly versionCodes: readonly string[];
  readonly status: TrackStatus;
  readonly userFraction?: number;
}

export async function getTrack(ctx: Ctx, editId: string, track: string): Promise<Release[]> {
  const r = await call(
    ctx,
    `${base(ctx)}/edits/${encodeURIComponent(editId)}/tracks/${encodeURIComponent(track)}`,
    { method: 'GET' },
    `read the ${track} track`,
  );
  const releases = isRecord(r) ? r['releases'] : undefined;
  if (releases === undefined) return [];
  if (!Array.isArray(releases)) throw new PlayError(`read the ${track} track: no releases list`);
  return releases.map((x): Release => {
    if (!isRecord(x) || !Array.isArray(x['versionCodes']) || typeof x['status'] !== 'string')
      throw new PlayError(`read the ${track} track: a release has no version codes or status`);
    const fraction = x['userFraction'];
    return {
      versionCodes: x['versionCodes'].map(String),
      status: x['status'] as TrackStatus,
      ...(typeof fraction === 'number' ? { userFraction: fraction } : {}),
    };
  });
}

export async function setTrack(
  ctx: Ctx,
  editId: string,
  track: string,
  release: Release,
): Promise<void> {
  if (release.userFraction !== undefined && !(release.userFraction > 0 && release.userFraction < 1))
    throw new PlayError('a staged rollout fraction must be between 0 and 1');
  // A staged release needs its fraction; a halted one keeps it; nothing else takes one.
  if (release.status === 'inProgress' && release.userFraction === undefined)
    throw new PlayError('an inProgress release needs a user fraction');
  if (
    release.userFraction !== undefined &&
    release.status !== 'inProgress' &&
    release.status !== 'halted'
  )
    throw new PlayError(`a ${release.status} release takes no user fraction`);
  await call(
    ctx,
    `${base(ctx)}/edits/${encodeURIComponent(editId)}/tracks/${encodeURIComponent(track)}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ track, releases: [release] }),
    },
    `update the ${track} track`,
  );
}

export interface UploadInput {
  readonly fetch: Fetch;
  readonly token: string;
  readonly packageName: string;
  readonly bundle: Uint8Array;
  /** SHA-256 of `bundle`, hex, as the sign job computed it. */
  readonly sha256: string;
  readonly versionCode: number;
}

/**
 * Uploads a signed bundle and releases it to the internal track. Refuses before any call when the
 * inputs are malformed, and refuses to commit when Play reports another hash or version code.
 */
export async function uploadToInternal(input: UploadInput): Promise<Bundle> {
  if (!PACKAGE.test(input.packageName)) throw new PlayError('the package name is malformed');
  if (!SHA256.test(input.sha256)) throw new PlayError('the bundle SHA-256 is malformed');
  if (!Number.isInteger(input.versionCode) || input.versionCode < 1)
    throw new PlayError('the version code is malformed');
  if (input.token === '') throw new PlayError('no Play access token');
  const ctx: Ctx = input;
  const edit = await openEdit(ctx);
  const r = await call(
    ctx,
    `${PLAY_UPLOAD}/${ctx.packageName}/edits/${encodeURIComponent(edit)}/bundles?uploadType=media`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: input.bundle,
    },
    'upload the bundle',
  );
  const got = toBundle(r, 'upload the bundle');
  if (got.sha256 !== input.sha256)
    throw new PlayError(
      `Play stored SHA-256 ${got.sha256}, but the signed bundle is ${input.sha256}`,
    );
  if (got.versionCode !== input.versionCode)
    throw new PlayError(
      `Play read version code ${String(got.versionCode)}, but the tag gives ${String(input.versionCode)}`,
    );
  await setTrack(ctx, edit, 'internal', {
    versionCodes: [String(input.versionCode)],
    status: 'completed',
  });
  await commitEdit(ctx, edit);
  return got;
}
