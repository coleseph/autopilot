import { describe, expect, it } from 'vitest';
import { uploadFile, type Clock } from './files.js';
import { run } from './run.js';
import { createGrantStore, ForeignGrantError } from './step-up.js';
import type { Transport } from './transport.js';

const FILE = '018f0000-0000-7000-8000-0000000000f1';
function fakeApi() {
  const seen: string[] = [];
  const fetchFn = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    seen.push(`${init?.method ?? 'GET'} ${new URL(u).pathname}`);
    let body: unknown = { fileId: FILE, status: 'clean', purpose: 'resume', sizeBytes: 3 };
    if (u.endsWith('/v1/files/uploads')) {
      body = {
        fileId: FILE,
        uploadUrl: 'https://store.test/put',
        uploadHeaders: { 'x-h': '1' },
        expiresInSeconds: 60,
      };
    } else if (u.endsWith('/complete')) {
      body = { fileId: FILE, status: 'pending' };
    }
    return Promise.resolve(
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }),
    );
  };
  return { seen, opts: { baseUrl: 'https://api.test', fetch: fetchFn as typeof fetch } as never };
}

const clock: Clock = { sleep: () => Promise.resolve(), now: () => 0 };
const meta = {
  purpose: 'resume',
  filename: 'cv.pdf',
  contentType: 'application/pdf',
  sizeBytes: 3,
} as never;

describe('uploadFile', () => {
  it('creates the upload, puts the bytes, completes, then waits for a clean scan', async () => {
    const a = fakeApi();
    const puts: string[] = [];
    const id = await uploadFile(
      a.opts,
      {
        meta,
        put: (t) => {
          puts.push(`${t.uploadUrl} ${t.uploadHeaders['x-h'] ?? ''}`);
          return Promise.resolve(true);
        },
      },
      clock,
    );
    expect(id).toBe(FILE);
    expect(puts).toEqual(['https://store.test/put 1']);
    expect(a.seen).toEqual([
      'POST /v1/files/uploads',
      `POST /v1/files/${FILE}/complete`,
      `GET /v1/files/${FILE}`,
    ]);
  });

  it('stops before completing when the store refuses the bytes', async () => {
    const a = fakeApi();
    await expect(
      uploadFile(a.opts, { meta, put: () => Promise.resolve(false) }, clock),
    ).rejects.toThrow('upload failed');
    expect(a.seen).toEqual(['POST /v1/files/uploads']);
  });
});

describe('run() with a transport that supplies no getAuth', () => {
  it('still sends a traceparent', async () => {
    const t: Transport = {
      kind: 'bearer',
      preflight: () => null,
      options: () => Promise.resolve({ baseUrl: 'https://api.test' }),
      randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    };
    const r = await run(t, async (o) => (await o.getAuth?.())?.traceparent);
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.value).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);
  });
});

describe('createGrantStore', () => {
  it('refuses a value that is not a grant object', () => {
    const store = createGrantStore<string>();
    expect(() => store.redeem('x' as never)).toThrow(ForeignGrantError);
  });
});
