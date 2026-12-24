/**
 * T-728 D4: the dev/test object store shared by the API and the workers (DEV_OBJECT_DIR). It stands
 * in for the two S3 buckets with the semantics the code relies on: versions, tags, content type,
 * conditional put, a size cap, ranged reads, server-side copy, and presigned PUT/GET URLs whose
 * signature binds the bucket, key, expiry, content type, length and tags.
 *
 * Layout: `<root>/<bucket>/<key>/v<n>` holds the bytes of version n and `<...>/m<n>.json` its
 * metadata; the current version is the highest n. `<root>/.sign-key` (0600) is the URL signing key,
 * created on first use, so every process on the directory verifies the same URLs.
 *
 * Containment (review condition 4): keys are checked segment by segment (no absolute keys, no `.`
 * or `..`, no empty segments, no backslash or NUL), the resolved path must sit under
 * `realpath(root)/<bucket>/`, every directory on the way is lstat-ed and refused if it is a
 * symlink, and files are opened with O_NOFOLLOW.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export type DevBucket = 'quarantine' | 'clean';
const BUCKETS: readonly DevBucket[] = ['quarantine', 'clean'];

/** The store's own cap on one object, as S3 caps one PUT; uploads are capped lower by policy. */
export const DEV_OBJECT_MAX_BYTES = 64 * 1024 * 1024;

export class DevObjectError extends Error {
  constructor(
    readonly code:
      | 'bad_key'
      | 'symlink'
      | 'too_large'
      | 'precondition_failed'
      | 'bad_signature'
      | 'expired'
      | 'bad_request',
  ) {
    super(`dev object store: ${code}`);
    this.name = 'DevObjectError';
  }
}

export interface DevObjectMeta {
  readonly versionId: string;
  readonly sizeBytes: number;
  readonly contentType: string;
  readonly tags: Readonly<Record<string, string>>;
}

const SEGMENT = /^[A-Za-z0-9._-]+$/;

/** Throws bad_key unless every segment is a plain name. */
export function checkDevObjectKey(key: string): string {
  if (key.length === 0 || key.length > 1024 || key.startsWith('/') || /[\\\0]/.test(key))
    throw new DevObjectError('bad_key');
  for (const seg of key.split('/'))
    // v<n> and m<n>.json name a version's files inside an object's directory.
    if (
      seg === '' ||
      seg === '.' ||
      seg === '..' ||
      !SEGMENT.test(seg) ||
      /^(v\d+|m\d+\.json)$/.test(seg)
    )
      throw new DevObjectError('bad_key');
  return key;
}

const isBucket = (b: string): b is DevBucket => (BUCKETS as readonly string[]).includes(b);

async function lstatOrNull(p: string): Promise<Stats | null> {
  try {
    return await lstat(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export interface DevObjectDir {
  put(
    bucket: DevBucket,
    key: string,
    bytes: Uint8Array,
    opts?: {
      contentType?: string;
      tags?: Readonly<Record<string, string>>;
      /** S3 `If-None-Match: *`: fail with precondition_failed when the key has a version. */
      ifNoneMatch?: '*';
    },
  ): Promise<DevObjectMeta>;
  /** Current version, or the given one; null when absent. */
  head(bucket: DevBucket, key: string, versionId?: string): Promise<DevObjectMeta | null>;
  /** Bytes of the current or given version, optionally `start..end` inclusive; null when absent. */
  get(
    bucket: DevBucket,
    key: string,
    opts?: { versionId?: string; start?: number; end?: number },
  ): Promise<Uint8Array | null>;
  copy(
    from: { bucket: DevBucket; key: string; versionId: string },
    to: { bucket: DevBucket; key: string; tags?: Readonly<Record<string, string>> },
  ): Promise<DevObjectMeta>;
  /** Deletes one version, or every version when none is given. Missing is not an error. */
  delete(bucket: DevBucket, key: string, versionId?: string): Promise<void>;
  /**
   * Deletes every object and version under `prefix` (which ends in `/`), as a versioned S3 delete
   * by prefix does; returns how many versions were removed. A symlink anywhere under the prefix
   * fails the call before anything is deleted.
   */
  deletePrefix(bucket: DevBucket, prefix: string): Promise<number>;
  presign(
    method: 'PUT' | 'GET',
    bucket: DevBucket,
    key: string,
    opts: {
      ttlSeconds: number;
      contentType?: string;
      sizeBytes?: number;
      tags?: Readonly<Record<string, string>>;
      filename?: string;
    },
  ): Promise<string>;
  /**
   * Serves a presigned request (the fixture server's /objects route): checks the signature and
   * expiry, then for PUT the exact content type, length and tags header, and stores the bytes.
   */
  serve(
    method: string,
    url: URL,
    headers: Readonly<Record<string, string | undefined>>,
    body: Uint8Array,
  ): Promise<{ status: number; body?: Uint8Array; headers?: Record<string, string> }>;
}

/** Canonical tag string: what a presigned PUT must send as `x-amz-tagging`. */
export const devTagString = (tags: Readonly<Record<string, string>>): string =>
  Object.entries(tags)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

/**
 * Opens the store at `root` (created if missing). `origin` is the loopback origin that serves
 * presigned URLs (the fixture network). `now` is for tests.
 */
export async function openDevObjectDir(
  root: string,
  origin: string,
  now: () => number = Date.now,
): Promise<DevObjectDir> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const base = await realpath(root);
  for (const b of BUCKETS) await mkdir(join(base, b), { recursive: true, mode: 0o700 });
  const keyFile = join(base, '.sign-key');
  let signKey: Buffer;
  try {
    signKey = await readFile(keyFile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    try {
      await writeFile(keyFile, randomBytes(32), { mode: 0o600, flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    signKey = await readFile(keyFile);
  }

  /** The object's directory, after containment and symlink checks on every component. */
  async function objectDir(bucket: DevBucket, key: string, create: boolean): Promise<string> {
    if (!isBucket(bucket)) throw new DevObjectError('bad_key');
    checkDevObjectKey(key);
    const bucketDir = join(base, bucket);
    const target = resolve(bucketDir, key);
    if (!target.startsWith(bucketDir + sep)) throw new DevObjectError('bad_key');
    const bst = await lstatOrNull(bucketDir);
    if (bst === null || bst.isSymbolicLink() || !bst.isDirectory())
      throw new DevObjectError('symlink');
    let at = bucketDir;
    for (const seg of key.split('/')) {
      at = join(at, seg);
      let st = await lstatOrNull(at);
      if (st === null) {
        if (!create) return target;
        // Two writers can reach a missing folder at once: the second mkdir finds it made. The
        // folder is then checked like any existing one, so a symlink planted in between still fails.
        await mkdir(at, { mode: 0o700 }).catch((err: unknown) => {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        });
        st = await lstatOrNull(at);
      }
      if (st === null || st.isSymbolicLink() || !st.isDirectory())
        throw new DevObjectError('symlink');
    }
    return target;
  }

  async function versions(dir: string): Promise<number[]> {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    return names
      .filter((n) => /^v\d+$/.test(n))
      .map((n) => Number(n.slice(1)))
      .sort((a, b) => a - b);
  }

  async function readNoFollow(path: string): Promise<Buffer | null> {
    let fh;
    try {
      fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return null;
      if (code === 'ELOOP') throw new DevObjectError('symlink');
      throw err;
    }
    try {
      return await fh.readFile();
    } finally {
      await fh.close();
    }
  }

  async function writeNoFollow(path: string, bytes: Uint8Array): Promise<void> {
    const fh = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await fh.writeFile(bytes);
    } finally {
      await fh.close();
    }
  }

  const versionNumber = (versionId: string): number => {
    if (!/^v\d{1,9}$/.test(versionId)) throw new DevObjectError('bad_request');
    return Number(versionId.slice(1));
  };

  async function head(
    bucket: DevBucket,
    key: string,
    versionId?: string,
  ): Promise<DevObjectMeta | null> {
    const dir = await objectDir(bucket, key, false);
    const n = versionId === undefined ? (await versions(dir)).at(-1) : versionNumber(versionId);
    if (n === undefined) return null;
    const raw = await readNoFollow(join(dir, `m${String(n)}.json`));
    return raw === null ? null : (JSON.parse(raw.toString('utf8')) as DevObjectMeta);
  }

  async function put(
    bucket: DevBucket,
    key: string,
    bytes: Uint8Array,
    opts: Parameters<DevObjectDir['put']>[3] = {},
  ): Promise<DevObjectMeta> {
    if (bytes.byteLength > DEV_OBJECT_MAX_BYTES) throw new DevObjectError('too_large');
    const dir = await objectDir(bucket, key, true);
    for (;;) {
      const existing = await versions(dir);
      if (opts.ifNoneMatch === '*' && existing.length > 0)
        throw new DevObjectError('precondition_failed');
      const n = (existing.at(-1) ?? 0) + 1;
      const meta: DevObjectMeta = {
        versionId: `v${String(n)}`,
        sizeBytes: bytes.byteLength,
        contentType: opts.contentType ?? 'application/octet-stream',
        tags: { ...(opts.tags ?? {}) },
      };
      try {
        // O_EXCL on the version file makes two racing writers pick different numbers.
        await writeNoFollow(join(dir, `v${String(n)}`), bytes);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw err;
      }
      await writeNoFollow(join(dir, `m${String(n)}.json`), Buffer.from(JSON.stringify(meta)));
      return meta;
    }
  }

  async function get(
    bucket: DevBucket,
    key: string,
    opts: { versionId?: string; start?: number; end?: number } = {},
  ): Promise<Uint8Array | null> {
    const meta = await head(bucket, key, opts.versionId);
    if (meta === null) return null;
    const dir = await objectDir(bucket, key, false);
    const bytes = await readNoFollow(join(dir, meta.versionId));
    if (bytes === null) return null;
    if (opts.start === undefined) return new Uint8Array(bytes);
    return new Uint8Array(bytes.subarray(opts.start, (opts.end ?? bytes.length - 1) + 1));
  }

  async function del(bucket: DevBucket, key: string, versionId?: string): Promise<void> {
    const dir = await objectDir(bucket, key, false);
    if ((await lstatOrNull(dir)) === null) return;
    if (versionId === undefined) {
      for (const n of await versions(dir)) {
        await rm(join(dir, `v${String(n)}`), { force: true });
        await rm(join(dir, `m${String(n)}.json`), { force: true });
      }
      return;
    }
    const n = versionNumber(versionId);
    await rm(join(dir, `v${String(n)}`), { force: true });
    await rm(join(dir, `m${String(n)}.json`), { force: true });
  }

  /** Version files under `dir`; throws symlink on any symlink in the tree. */
  async function countVersions(dir: string): Promise<number> {
    let n = 0;
    for (const entry of await readdir(dir)) {
      const at = join(dir, entry);
      const st = await lstat(at);
      if (st.isSymbolicLink()) throw new DevObjectError('symlink');
      if (st.isDirectory()) n += await countVersions(at);
      else if (/^v\d+$/.test(entry)) n += 1;
    }
    return n;
  }

  async function deletePrefix(bucket: DevBucket, prefix: string): Promise<number> {
    if (!prefix.endsWith('/')) throw new DevObjectError('bad_key');
    const dir = await objectDir(bucket, prefix.slice(0, -1), false);
    const st = await lstatOrNull(dir);
    if (st === null) return 0;
    if (st.isSymbolicLink() || !st.isDirectory()) throw new DevObjectError('symlink');
    const n = await countVersions(dir);
    await rm(dir, { recursive: true, force: true });
    return n;
  }

  const sign = (fields: readonly string[]): string =>
    createHmac('sha256', signKey).update(fields.join('\n')).digest('hex');

  const signedFields = (method: string, bucket: string, key: string, q: URLSearchParams) => [
    method,
    bucket,
    key,
    q.get('exp') ?? '',
    q.get('ct') ?? '',
    q.get('len') ?? '',
    q.get('tags') ?? '',
    q.get('fn') ?? '',
  ];

  return {
    put,
    head,
    get,
    delete: del,
    deletePrefix,
    async copy(from, to) {
      const meta = await head(from.bucket, from.key, from.versionId);
      const bytes = await get(from.bucket, from.key, { versionId: from.versionId });
      if (meta === null || bytes === null) throw new DevObjectError('bad_request');
      return put(to.bucket, to.key, bytes, {
        contentType: meta.contentType,
        tags: to.tags ?? meta.tags,
      });
    },
    presign(method, bucket, key, o) {
      checkDevObjectKey(key);
      if (!isBucket(bucket)) throw new DevObjectError('bad_key');
      const q = new URLSearchParams({ exp: String(Math.floor(now() / 1000) + o.ttlSeconds) });
      if (method === 'PUT') {
        q.set('ct', o.contentType ?? 'application/octet-stream');
        q.set('len', String(o.sizeBytes ?? 0));
        if (o.tags !== undefined && Object.keys(o.tags).length > 0)
          q.set('tags', devTagString(o.tags));
      } else if (o.filename !== undefined) q.set('fn', o.filename);
      q.set('sig', sign(signedFields(method, bucket, key, q)));
      return Promise.resolve(`${origin}/objects/${bucket}/${key}?${q.toString()}`);
    },
    async serve(method, url, headers, body) {
      const m = /^\/objects\/(quarantine|clean)\/(.+)$/.exec(url.pathname);
      if (m === null || (method !== 'PUT' && method !== 'GET')) return { status: 400 };
      const [, bucket, key] = m as unknown as [string, DevBucket, string];
      try {
        checkDevObjectKey(key);
      } catch {
        return { status: 400 };
      }
      const q = url.searchParams;
      const expected = Buffer.from(sign(signedFields(method, bucket, key, q)), 'hex');
      const given = Buffer.from(q.get('sig') ?? '', 'hex');
      if (given.length !== expected.length || !timingSafeEqual(given, expected))
        return { status: 403 };
      if (Number(q.get('exp')) < Math.floor(now() / 1000)) return { status: 403 };
      if (method === 'GET') {
        const bytes = await get(bucket, key);
        if (bytes === null) return { status: 404 };
        const fn = q.get('fn');
        return {
          status: 200,
          body: bytes,
          headers: {
            'content-disposition':
              fn === null
                ? 'attachment'
                : `attachment; filename="${fn.replace(/["\\\r\n]/g, '_')}"`,
          },
        };
      }
      if (headers['content-type'] !== q.get('ct')) return { status: 403 };
      if (String(body.byteLength) !== q.get('len')) return { status: 403 };
      if ((headers['x-amz-tagging'] ?? '') !== (q.get('tags') ?? '')) return { status: 403 };
      const tags = Object.fromEntries(new URLSearchParams(q.get('tags') ?? ''));
      try {
        await put(bucket, key, body, { contentType: q.get('ct') ?? '', tags });
      } catch (err) {
        if (err instanceof DevObjectError) return { status: err.code === 'too_large' ? 413 : 400 };
        throw err;
      }
      return { status: 200 };
    },
  };
}
