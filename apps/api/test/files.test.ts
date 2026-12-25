import { resolveDeployment } from '@autopilot/ats-core';
import { UserKey } from '@autopilot/crypto';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createFilesService } from '../src/files/service';
import { clamdScanner, createEicarScanner, EICAR } from '@autopilot/files';
import { as, testApp, USER_A, USER_B } from './helpers';
import { MemoryFilesRepo, MemoryObjectStore, pdf } from './files-doubles';

function setup() {
  const repo = new MemoryFilesRepo();
  const store = new MemoryObjectStore();
  const svc = createFilesService({ repo, store });
  const upload = async (
    user: string,
    bytes: Uint8Array,
    o: {
      purpose?: 'resume' | 'writing_sample' | 'audio';
      filename?: string;
      contentType?: string;
    } = {},
  ) => {
    const r = await svc.requestUpload(user, {
      purpose: o.purpose ?? 'resume',
      filename: o.filename ?? 'cv.pdf',
      contentType: o.contentType ?? 'application/pdf',
      sizeBytes: bytes.length,
    });
    const key = repo.rows.get(r.fileId)?.objectKey ?? '';
    await store.put('quarantine', key, bytes); // what the client's PUT does
    return { ...r, key };
  };
  return { repo, store, svc, upload };
}

describe('upload policy', () => {
  it('complete queues the scan from a HEAD alone and answers pending (T-716 AC 1)', async () => {
    const { svc, store, upload, repo } = setup();
    const u = await upload(USER_A, pdf());
    expect(u.upload.url).toContain('quarantine');
    expect(await svc.complete(USER_A, u.fileId)).toBe('pending');
    expect(store.gets).toBe(0); // no object byte ever enters the API
    expect(store.has('quarantine', u.key)).toBe(true);
    expect(store.has('clean', u.key)).toBe(false);
    expect(repo.rows.get(u.fileId)).toMatchObject({ scanStatus: 'pending', scanVersionId: 'v1' });
    expect(repo.rows.get(u.fileId)?.scanRequestedAt).toBeInstanceOf(Date);
    expect(repo.scanQueue).toEqual([{ fileId: u.fileId, userId: USER_A }]);
    // Nothing is served until the worker marks it clean.
    await expect(svc.downloadUrl(USER_A, u.fileId)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('complete is idempotent: a repeat queues no second scan', async () => {
    const { svc, upload, repo } = setup();
    const u = await upload(USER_A, pdf());
    await svc.complete(USER_A, u.fileId);
    expect(await svc.complete(USER_A, u.fileId)).toBe('pending');
    expect(repo.scanQueue).toHaveLength(1);
  });

  it('the scan is pinned to the version HEAD saw, so a later PUT cannot swap the bytes', async () => {
    const { svc, store, upload, repo } = setup();
    const u = await upload(USER_A, pdf());
    await svc.complete(USER_A, u.fileId);
    await store.put('quarantine', u.key, new Uint8Array([1, 2, 3])); // the client PUTs again
    expect(repo.rows.get(u.fileId)?.scanVersionId).toBe('v1');
    expect(await svc.complete(USER_A, u.fileId)).toBe('pending');
    expect(repo.rows.get(u.fileId)?.scanVersionId).toBe('v1');
    expect(repo.scanQueue).toHaveLength(1);
  });

  it('a clean row is reported as is, and download works once the worker marked it clean', async () => {
    const { svc, upload, repo } = setup();
    const u = await upload(USER_A, pdf());
    await svc.complete(USER_A, u.fileId);
    Object.assign(repo.rows.get(u.fileId) ?? {}, { scanStatus: 'clean' });
    expect(await svc.complete(USER_A, u.fileId)).toBe('clean');
    const dl = await svc.downloadUrl(USER_A, u.fileId);
    expect(dl.url).toContain('response-content-disposition=attachment');
    expect(dl.expiresInSeconds).toBeLessThanOrEqual(600);
    // A caller may shorten the link, never lengthen it (clamped to 30..300 s).
    expect((await svc.downloadUrl(USER_A, u.fileId, { ttlSeconds: 90 })).expiresInSeconds).toBe(90);
    expect((await svc.downloadUrl(USER_A, u.fileId, { ttlSeconds: 1 })).expiresInSeconds).toBe(30);
    expect((await svc.downloadUrl(USER_A, u.fileId, { ttlSeconds: 86_400 })).expiresInSeconds).toBe(
      300,
    );
  });

  it('status reports status, purpose and size only', async () => {
    const { svc, upload } = setup();
    const u = await upload(USER_A, pdf());
    expect(await svc.status(USER_A, u.fileId)).toEqual({
      fileId: u.fileId,
      status: 'pending',
      purpose: 'resume',
      sizeBytes: pdf().length,
    });
    await expect(svc.status(USER_B, u.fileId)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('reports a missing upload as a conflict and queues nothing', async () => {
    const { svc, repo } = setup();
    const r = await svc.requestUpload(USER_A, {
      purpose: 'resume',
      filename: 'x.pdf',
      contentType: 'application/pdf',
      sizeBytes: 10,
    });
    await expect(svc.complete(USER_A, r.fileId)).rejects.toMatchObject({ code: 'conflict' });
    expect(repo.scanQueue).toEqual([]);
  });

  it('rejects an object over the purpose cap without reading or deleting it (lifecycle expires it)', async () => {
    const { svc, store, upload, repo } = setup();
    const u = await upload(USER_A, pdf());
    // The signed PUT pins the length, but the cap is still checked on what HEAD reports.
    await store.put('quarantine', u.key, new Uint8Array(4 * 1024 * 1024 + 1));
    await expect(svc.complete(USER_A, u.fileId)).rejects.toMatchObject({ code: 'invalid_request' });
    // The API has no delete on quarantine (T-716); the 2-day lifecycle rule removes the object.
    expect(store.has('quarantine', u.key)).toBe(true);
    expect(repo.rows.has(u.fileId)).toBe(false);
    expect(store.gets).toBe(0);
  });

  it('complete waits on one HEAD and reads no body for a 10 MB object over a slow store (AC 1)', async () => {
    const { svc, store, upload } = setup();
    const u = await upload(USER_A, new Uint8Array(10 * 1024 * 1024), {
      purpose: 'audio',
      filename: 'a.webm',
      contentType: 'audio/webm',
    });
    // A slow store (T-814: held by the test, not by a clock). complete waits on exactly one HEAD and
    // reads no body, so its time is one HEAD round trip whatever the object's size.
    const slowHead = store.head.bind(store);
    let heads = 0;
    let releaseHead: () => void = () => undefined;
    store.head = async (b, k) => {
      heads += 1;
      await new Promise<void>((r) => {
        releaseHead = r;
      });
      return slowHead(b, k);
    };
    let outcome: string | undefined;
    const p = svc.complete(USER_A, u.fileId).then((o) => (outcome = o));
    await vi.waitFor(() => {
      expect(heads).toBe(1);
    });
    expect(outcome).toBeUndefined();
    releaseHead();
    await p;
    expect(outcome).toBe('pending');
    expect(heads).toBe(1);
    expect(store.gets).toBe(0);
  });

  it('50 concurrent completes of 10 MB objects keep the heap flat (AC 2)', async () => {
    const { svc, store, upload } = setup();
    const big = new Uint8Array(10 * 1024 * 1024);
    const files = await Promise.all(
      Array.from({ length: 50 }, () =>
        upload(USER_A, big, { purpose: 'audio', filename: 'a.webm', contentType: 'audio/webm' }),
      ),
    );
    global.gc?.();
    const before = process.memoryUsage().heapUsed;
    await Promise.all(files.map((f) => svc.complete(USER_A, f.fileId)));
    // 50 x 10 MB would add 500 MB if the bodies were read; HEAD adds only bookkeeping.
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(20 * 1024 * 1024);
    expect(store.gets).toBe(0);
  });

  it('declared type must match extension and be allowed for the purpose', async () => {
    const { svc } = setup();
    const base = { purpose: 'resume' as const, sizeBytes: 100 };
    await expect(
      svc.requestUpload(USER_A, { ...base, filename: 'cv.pdf', contentType: 'image/png' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      svc.requestUpload(USER_A, { ...base, filename: 'cv.exe', contentType: 'application/pdf' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      svc.requestUpload(USER_A, { ...base, filename: 'cv.svg', contentType: 'image/svg+xml' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      svc.requestUpload(USER_A, { ...base, filename: 'cv.html', contentType: 'text/html' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      svc.requestUpload(USER_A, {
        ...base,
        filename: 'cv.pdf',
        contentType: 'application/pdf',
        sizeBytes: 6 * 1024 * 1024,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    // T-203 section 4.1: the extractor Lambda takes the file in its 6 MB payload, so resumes cap at 4 MiB.
    await expect(
      svc.requestUpload(USER_A, {
        ...base,
        filename: 'cv.pdf',
        contentType: 'application/pdf',
        sizeBytes: 4 * 1024 * 1024 + 1,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('audio is tagged retention=24h on the signed upload (T-602; the worker tags the copy)', async () => {
    const { store, upload } = setup();
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
    const a = await upload(USER_A, webm, {
      purpose: 'audio',
      filename: 'a.webm',
      contentType: 'audio/webm',
    });
    expect(store.signedTags.get(`quarantine:${a.key}`)).toEqual({ retention: '24h' });
    // Other purposes carry no retention tag.
    const r = await upload(USER_A, pdf());
    expect(store.signedTags.has(`quarantine:${r.key}`)).toBe(false);
  });

  it('object keys never contain the user-supplied file name', async () => {
    const { upload, repo } = setup();
    const u = await upload(USER_A, pdf(), { filename: '../../etc/passwd.pdf' });
    expect(u.key).toMatch(/^users\/[0-9a-f-]+\/resume\/[0-9a-f-]+$/);
    expect(repo.rows.get(u.fileId)?.originalFilename).toBe('passwd.pdf');
  });
});

describe('isolation', () => {
  it("another user's file cannot be completed or downloaded (AC 3)", async () => {
    const { svc, upload } = setup();
    const u = await upload(USER_A, pdf());
    await svc.complete(USER_A, u.fileId);
    await expect(svc.downloadUrl(USER_B, u.fileId)).rejects.toMatchObject({ code: 'not_found' });
    await expect(svc.complete(USER_B, u.fileId)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('over HTTP: owner gets a URL, other user gets 404, anonymous 401', async () => {
    const app = await testApp();
    const ok = await app.inject({
      url: `/v1/files/018f0000-0000-7000-8000-000000000001/download-url`,
      headers: as(USER_A),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ url: string }>().url).toContain('attachment');
    const other = await app.inject({
      url: `/v1/files/018f0000-0000-7000-8000-000000000001/download-url`,
      headers: as(USER_B),
    });
    expect(other.statusCode).toBe(404);
    expect(
      (await app.inject({ url: `/v1/files/018f0000-0000-7000-8000-000000000001/download-url` }))
        .statusCode,
    ).toBe(401);
  });

  it('over HTTP: createUpload validates the declaration', async () => {
    const app = await testApp();
    const body = {
      purpose: 'resume',
      filename: 'cv.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1000,
    };
    const ok = await app.inject({
      method: 'POST',
      url: '/v1/files/uploads',
      headers: as(USER_A),
      payload: body,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ uploadUrl: string }>().uploadUrl).toContain('quarantine');
    const svg = await app.inject({
      method: 'POST',
      url: '/v1/files/uploads',
      headers: as(USER_A),
      payload: { ...body, filename: 'x.svg', contentType: 'image/svg+xml' },
    });
    expect(svg.statusCode).toBe(400);
    const server = await app.inject({
      method: 'POST',
      url: '/v1/files/uploads',
      headers: as(USER_A),
      payload: { ...body, purpose: 'trace' },
    });
    expect(server.statusCode).toBe(400); // server-generated purposes take no client bytes
  });
});

describe('server-generated objects are encrypted with the user DEK (S3)', () => {
  const key = (user: string) => new UserKey(user, 1, randomBytes(32));
  it('stores ciphertext, round-trips, and refuses another key or user', async () => {
    const { svc, store, repo } = setup();
    const k = key(USER_A);
    const id = await svc.putServerObject(
      USER_A,
      'trace',
      new Uint8Array(Buffer.from('secret trace')),
      k,
      'trace.json',
    );
    const row = repo.rows.get(id);
    expect(row?.dekEncrypted).toBe(true);
    const stored = await store.get('clean', row?.objectKey ?? '');
    expect(Buffer.from(stored ?? []).includes('secret trace')).toBe(false);
    expect(Buffer.from(await svc.getServerObject(USER_A, id, k)).toString()).toBe('secret trace');
    await expect(svc.getServerObject(USER_A, id, key(USER_A))).rejects.toThrow();
    await expect(svc.getServerObject(USER_B, id, key(USER_B))).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('scanner safety and server objects', () => {
  it('the EICAR-only scanner refuses to be created when the deployment is prod', () => {
    const prod = resolveDeployment({ buildTarget: 'prod', env: { AUTOPILOT_ENV: 'prod' } });
    expect(prod.isProd).toBe(true);
    expect(() => createEicarScanner(prod)).toThrow(/production/);
    expect(() => createEicarScanner()).not.toThrow(); // the test process is never prod
  });
  it('downloadUrl refuses server-encrypted objects (served through getServerObject)', async () => {
    const { svc } = setup();
    const key = new UserKey(USER_A, 1, randomBytes(32));
    const id = await svc.putServerObject(USER_A, 'export', new Uint8Array(3), key, 'e.json');
    await expect(svc.downloadUrl(USER_A, id)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('clamd adapter', () => {
  function fakeClamd(reply: string): Promise<{ port: number; close: () => void }> {
    return new Promise((resolve) => {
      const server = net.createServer((sock) => {
        let seen = Buffer.alloc(0);
        let replied = false;
        sock.on('data', (d: Buffer) => {
          seen = Buffer.concat([seen, d]);
          if (!replied && seen.subarray(-4).equals(Buffer.alloc(4))) {
            replied = true;
            sock.end(`${reply}\0`);
          }
        });
      });
      server.listen(0, '127.0.0.1', () => {
        resolve({ port: (server.address() as net.AddressInfo).port, close: () => server.close() });
      });
    });
  }
  it('maps OK, FOUND and garbage replies; garbage fails closed', async () => {
    for (const [reply, want] of [
      ['stream: OK', 'clean'],
      ['stream: Eicar-Signature FOUND', 'infected'],
      ['stream: bad ERROR', 'error'],
    ] as const) {
      const s = await fakeClamd(reply);
      const scanner = clamdScanner({ host: '127.0.0.1', port: s.port });
      if (want === 'error') await expect(scanner.scan(new Uint8Array(10))).rejects.toThrow();
      else expect((await scanner.scan(new Uint8Array(200_000))).clean).toBe(want === 'clean');
      s.close();
    }
  });
});

async function* chunked(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
  await Promise.resolve();
}

describe('streaming scan (T-716)', () => {
  it('the EICAR scanner finds a signature split across any two chunks', async () => {
    const scanner = createEicarScanner();
    const body = Buffer.concat([
      Buffer.alloc(1000, 0x41),
      Buffer.from(EICAR),
      Buffer.alloc(1000, 0x42),
    ]);
    for (const size of [1, 7, 33, 67, 68, 500, 5000]) {
      const r = await scanner.scanStream(chunked(body, size));
      expect(r, `chunk size ${String(size)}`).toMatchObject({
        clean: false,
        signature: 'Eicar-Test-Signature',
      });
    }
    expect((await scanner.scanStream(chunked(Buffer.alloc(5000, 0x41), 64))).clean).toBe(true);
  });

  it('a stream that errors rejects: never treated as clean', async () => {
    const broken = (async function* () {
      yield new Uint8Array(10);
      await Promise.resolve();
      throw new Error('socket reset');
    })();
    await expect(createEicarScanner().scanStream(broken)).rejects.toThrow('socket reset');
  });

  it('streams 50 MB through the scanner with a bounded heap', async () => {
    const chunk = new Uint8Array(64 * 1024);
    const gen = (async function* () {
      for (let i = 0; i < 800; i++) yield chunk;
      await Promise.resolve();
    })();
    const before = process.memoryUsage().heapUsed;
    let peak = 0;
    const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 5);
    const r = await createEicarScanner().scanStream(gen);
    clearInterval(timer);
    expect(r.clean).toBe(true);
    expect(peak - before).toBeLessThan(20 * 1024 * 1024);
  });

  it('clamd: a stream scans clean; an error mid-stream rejects', async () => {
    const server = net.createServer((sock) => {
      let seen = Buffer.alloc(0);
      let replied = false;
      sock.on('error', () => undefined);
      sock.on('data', (d: Buffer) => {
        seen = Buffer.concat([seen, d]);
        if (!replied && seen.subarray(-4).equals(Buffer.alloc(4)) && seen.length > 20) {
          replied = true;
          sock.end('stream: OK\0');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    const scanner = clamdScanner({ host: '127.0.0.1', port });
    expect((await scanner.scanStream(chunked(new Uint8Array(300_000), 100_000))).clean).toBe(true);
    const broken = (async function* () {
      yield new Uint8Array(100);
      await Promise.resolve();
      throw new Error('object read failed');
    })();
    await expect(scanner.scanStream(broken)).rejects.toThrow('object read failed');
    server.close();
  });
});

describe('ObjectStore.head (T-716)', () => {
  it('reports size and a version that changes on every put; null when absent', async () => {
    const store = new MemoryObjectStore();
    expect(await store.head('quarantine', 'k')).toBeNull();
    await store.put('quarantine', 'k', new Uint8Array(5));
    const first = await store.head('quarantine', 'k');
    expect(first?.sizeBytes).toBe(5);
    await store.put('quarantine', 'k', new Uint8Array(9));
    const second = await store.head('quarantine', 'k');
    expect(second?.sizeBytes).toBe(9);
    expect(second?.versionId).not.toBe(first?.versionId);
  });
});
