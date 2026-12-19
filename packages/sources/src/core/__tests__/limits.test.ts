/** Response caps, deadlines and conditional requests (T-301 S2, TM-DSC-03). */
import { Readable } from 'node:stream';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createSafeFetcher } from '../fetcher.js';
import { FetchPolicyError } from '../net-policy.js';
import { fakeTransport, tableResolver, UA } from './fakes.js';

const MiB = 1024 * 1024;
const resolve = tableResolver();
const codeOf = (p: Promise<unknown>): Promise<string | undefined> =>
  p.then(
    () => undefined,
    (err: unknown) => (err instanceof FetchPolicyError ? err.code : String(err)),
  );

describe('decompression bombs', () => {
  // 64 MiB of zeros compresses to a few tens of KiB.
  const zeros = Buffer.alloc(64 * MiB);
  const gzBomb = gzipSync(zeros);
  const brBomb = brotliCompressSync(zeros);

  it.each([
    ['gzip', gzBomb],
    ['br', brBomb],
  ])('stops a %s bomb at the decoded-size cap', async (encoding, bomb) => {
    expect(bomb.length).toBeLessThan(MiB);
    const transport = fakeTransport(() => ({
      status: 200,
      headers: { 'content-encoding': encoding },
      body: bomb,
    }));
    const fetch = createSafeFetcher({
      transport,
      resolve,
      userAgent: UA,
      limits: { maxBytes: MiB },
    });
    const before = process.memoryUsage().arrayBuffers;
    expect(await codeOf(fetch({ url: 'https://bomb.example.com/' }))).toBe('response_too_large');
    // Did not buffer the inflated payload.
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(32 * MiB);
  });

  it('decodes a normal gzip body', async () => {
    const transport = fakeTransport(() => ({
      status: 200,
      headers: { 'content-encoding': 'gzip' },
      body: gzipSync('{"jobs":[]}'),
    }));
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA });
    expect((await fetch({ url: 'https://ok.example.com/' })).body.toString()).toBe('{"jobs":[]}');
  });

  it('refuses unknown content encodings', async () => {
    const transport = fakeTransport(() => ({
      status: 200,
      headers: { 'content-encoding': 'zstd' },
      body: 'x',
    }));
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA });
    expect(await codeOf(fetch({ url: 'https://ok.example.com/' }))).toBe('unsupported_encoding');
  });
});

describe('size caps', () => {
  it('refuses a declared content-length over the cap without reading', async () => {
    let read = false;
    const transport = fakeTransport(() => ({
      status: 200,
      headers: { 'content-length': String(10 * MiB) },
      body: () =>
        new Readable({
          read() {
            read = true;
            this.push(null);
          },
        }),
    }));
    const fetch = createSafeFetcher({
      transport,
      resolve,
      userAgent: UA,
      limits: { maxWireBytes: MiB },
    });
    expect(await codeOf(fetch({ url: 'https://big.example.com/' }))).toBe('response_too_large');
    expect(read).toBe(false);
  });

  it('stops an undeclared stream at the wire cap', async () => {
    let pushed = 0;
    const transport = fakeTransport(() => ({
      status: 200,
      body: () =>
        new Readable({
          read() {
            pushed += 64 * 1024;
            this.push(Buffer.alloc(64 * 1024, 1));
          },
        }),
    }));
    const fetch = createSafeFetcher({
      transport,
      resolve,
      userAgent: UA,
      limits: { maxWireBytes: MiB, maxBytes: 4 * MiB },
    });
    expect(await codeOf(fetch({ url: 'https://endless.example.com/' }))).toBe('response_too_large');
    expect(pushed).toBeLessThan(4 * MiB);
  });
});

describe('deadline', () => {
  it('aborts a response that trickles past the deadline', async () => {
    const transport = fakeTransport(() => ({
      status: 200,
      body: () => new Readable({ read() {} }), // never ends
    }));
    const fetch = createSafeFetcher({
      transport,
      resolve,
      userAgent: UA,
      limits: { timeoutMs: 100 },
    });
    const started = Date.now();
    expect(await codeOf(fetch({ url: 'https://slow.example.com/' }))).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('aborts when the transport never answers', async () => {
    const fetch = createSafeFetcher({
      transport: (req) =>
        new Promise((_, reject) => {
          req.signal.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
      resolve,
      userAgent: UA,
      limits: { timeoutMs: 100 },
    });
    expect(await codeOf(fetch({ url: 'https://hang.example.com/' }))).toBe('timeout');
  });
});

describe('conditional requests and headers', () => {
  it('sends ETag / If-Modified-Since and returns 304 without a body', async () => {
    const transport = fakeTransport((req) =>
      req.headers['if-none-match'] === '"v1"'
        ? { status: 304, headers: { etag: '"v1"' } }
        : { status: 200, headers: { etag: '"v1"' }, body: 'full' },
    );
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA });
    const first = await fetch({ url: 'https://cond.example.com/' });
    expect(first.etag).toBe('"v1"');
    const second = await fetch({
      url: 'https://cond.example.com/',
      etag: '"v1"',
      lastModified: 'Sat, 19 Dec 2026 00:00:00 GMT',
    });
    expect(second.notModified).toBe(true);
    expect(second.body.length).toBe(0);
    expect(transport.requests[1]?.headers['if-modified-since']).toBe(
      'Sat, 19 Dec 2026 00:00:00 GMT',
    );
  });

  it('identifies itself with the configured User-Agent', async () => {
    const transport = fakeTransport(() => ({ status: 200 }));
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA });
    await fetch({ url: 'https://ua.example.com/' });
    expect(transport.requests[0]?.headers['user-agent']).toBe(UA);
  });
});
