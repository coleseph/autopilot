import { resolveDeployment } from '@autopilot/ats-core';
import { UserKey } from '@autopilot/crypto';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFilesService } from '../src/files/service';
import { clamdScanner, createEicarScanner, EICAR, type Scanner } from '../src/files/scanner';
import { as, testApp, USER_A, USER_B } from './helpers';
import { docx, makeZip, MemoryFilesRepo, MemoryObjectStore, pdf } from './files-doubles';

const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function setup(scanner: Scanner = createEicarScanner()) {
  const repo = new MemoryFilesRepo();
  const store = new MemoryObjectStore();
  const svc = createFilesService({ repo, store, scanner });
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
  it('clean PDF is released from quarantine and downloadable as an attachment', async () => {
    const { svc, store, upload, repo } = setup();
    const u = await upload(USER_A, pdf());
    expect(u.upload.url).toContain('quarantine');
    expect(await svc.complete(USER_A, u.fileId)).toBe('clean');
    expect(store.has('quarantine', u.key)).toBe(false);
    expect(store.has('clean', u.key)).toBe(true);
    expect(repo.rows.get(u.fileId)).toMatchObject({
      scanStatus: 'clean',
      mimeSniffed: 'application/pdf',
    });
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

  it('EICAR test file is quarantined and never served (AC 1)', async () => {
    const { svc, store, upload } = setup();
    const evil = new Uint8Array(Buffer.from(`%PDF-1.7\n${EICAR}\n`));
    const u = await upload(USER_A, evil);
    expect(await svc.complete(USER_A, u.fileId)).toBe('quarantined');
    expect(store.has('clean', u.key)).toBe(false);
    await expect(svc.downloadUrl(USER_A, u.fileId)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('mismatched extension/content is rejected and the object is removed (AC 2)', async () => {
    const { svc, store, upload, repo } = setup();
    const u = await upload(USER_A, new Uint8Array(Buffer.from('MZ\x90\x00 not a pdf')), {
      filename: 'cv.pdf',
    });
    await expect(svc.complete(USER_A, u.fileId)).rejects.toMatchObject({ code: 'invalid_request' });
    expect(store.has('quarantine', u.key)).toBe(false);
    expect(repo.rows.has(u.fileId)).toBe(false);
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

  it('SVG or HTML bytes hidden behind a text extension are rejected', async () => {
    const { svc, upload } = setup();
    for (const body of [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<!DOCTYPE html><html></html>',
      '  <html>x</html>',
    ]) {
      const u = await upload(USER_A, new Uint8Array(Buffer.from(body)), {
        purpose: 'writing_sample',
        filename: 'notes.txt',
        contentType: 'text/plain',
      });
      await expect(svc.complete(USER_A, u.fileId)).rejects.toMatchObject({
        code: 'invalid_request',
      });
    }
  });

  it('plain text writing sample is accepted', async () => {
    const { svc, upload } = setup();
    const u = await upload(USER_A, new Uint8Array(Buffer.from('I led a team of five.\n')), {
      purpose: 'writing_sample',
      filename: 'sample.txt',
      contentType: 'text/plain',
    });
    expect(await svc.complete(USER_A, u.fileId)).toBe('clean');
  });

  it('DOCX: valid is accepted; zip bomb, too many entries, macros and path traversal are rejected', async () => {
    const { svc, upload } = setup();
    const opts = { filename: 'cv.docx', contentType: MIME_DOCX };
    expect(await svc.complete(USER_A, (await upload(USER_A, docx(), opts)).fileId)).toBe('clean');
    const bad = [
      docx([{ name: 'word/big.xml', declaredSize: 2 * 1024 * 1024 * 1024 }]),
      makeZip(Array.from({ length: 600 }, (_, i) => ({ name: `f${i}.xml` }))),
      docx([{ name: 'word/vbaProject.bin', data: 'x' }]),
      docx([{ name: '../../evil.xml', data: 'x' }]),
      makeZip([{ name: 'other.txt', data: 'x' }]),
    ];
    for (const z of bad) {
      const u = await upload(USER_A, z, opts);
      await expect(svc.complete(USER_A, u.fileId)).rejects.toMatchObject({
        code: 'invalid_request',
      });
    }
  });

  it('audio is tagged retention=24h on the signed upload and on the copy to clean (T-602)', async () => {
    const { svc, store, upload } = setup();
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
    const a = await upload(USER_A, webm, {
      purpose: 'audio',
      filename: 'a.webm',
      contentType: 'audio/webm',
    });
    expect(store.signedTags.get(`quarantine:${a.key}`)).toEqual({ retention: '24h' });
    expect(await svc.complete(USER_A, a.fileId)).toBe('clean');
    expect(store.tags.get(`clean:${a.key}`)).toEqual({ retention: '24h' });
    // Other purposes carry no retention tag.
    const r = await upload(USER_A, pdf());
    expect(store.signedTags.has(`quarantine:${r.key}`)).toBe(false);
    await svc.complete(USER_A, r.fileId);
    expect(store.tags.has(`clean:${r.key}`)).toBe(false);
  });

  it('audio is sniffed by magic bytes', async () => {
    const { svc, upload } = setup();
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
    const ok = await upload(USER_A, webm, {
      purpose: 'audio',
      filename: 'a.webm',
      contentType: 'audio/webm',
    });
    expect(await svc.complete(USER_A, ok.fileId)).toBe('clean');
    const fake = await upload(USER_A, pdf(), {
      purpose: 'audio',
      filename: 'a.webm',
      contentType: 'audio/webm',
    });
    await expect(svc.complete(USER_A, fake.fileId)).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('a scanner failure fails closed: the file stays pending in quarantine', async () => {
    const down: Scanner = {
      scan: () => Promise.reject(new Error('clamd down')),
      scanStream: () => Promise.reject(new Error('clamd down')),
    };
    const { svc, store, upload, repo } = setup(down);
    const u = await upload(USER_A, pdf());
    await expect(svc.complete(USER_A, u.fileId)).rejects.toThrow('clamd down');
    expect(repo.rows.get(u.fileId)?.scanStatus).toBe('pending');
    expect(store.has('clean', u.key)).toBe(false);
    await expect(svc.downloadUrl(USER_A, u.fileId)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('complete is idempotent and reports a missing upload as a conflict', async () => {
    const { svc, upload } = setup();
    const u = await upload(USER_A, pdf());
    await svc.complete(USER_A, u.fileId);
    expect(await svc.complete(USER_A, u.fileId)).toBe('clean');
    const r = await svc.requestUpload(USER_A, {
      purpose: 'resume',
      filename: 'x.pdf',
      contentType: 'application/pdf',
      sizeBytes: 10,
    });
    await expect(svc.complete(USER_A, r.fileId)).rejects.toMatchObject({ code: 'conflict' });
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
