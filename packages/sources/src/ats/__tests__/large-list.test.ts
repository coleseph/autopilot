/**
 * A large employer's whole list in one answer (found by the T-832 crawl rehearsal). Greenhouse and
 * Lever send every posting with its description in one unpaged list. At about 4 KB a posting, a
 * board over about 1,200 postings is over the 5 MiB a response may decode to, so the board failed
 * on every read and none of its jobs was ever stored.
 */
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { discoveryClient, type BoardRef } from '../../core/connector.js';
import { createSafeFetcher, LIST_MAX_BYTES } from '../../core/fetcher.js';
import { FetchPolicyError } from '../../core/net-policy.js';
import { createDiscoveryRuntime } from '../../core/runtime.js';
import { fakeTransport, tableResolver, UA } from '../../core/__tests__/fakes.js';
import { greenhouseConnector as greenhouse } from '../greenhouse.js';
import { leverConnector as lever } from '../lever.js';

const MiB = 1024 * 1024;
const TEXT = `<p>${'We build tools for people who hire. '.repeat(110)}</p>`;
const board = (ats: string): BoardRef => ({
  id: '00000000-0000-7000-8000-000000000001',
  ats,
  slug: 'bigco',
  url: null,
  etag: null,
});

function clientOver(body: Buffer, headers: Record<string, string>) {
  const transport = fakeTransport(() => ({ status: 200, headers, body }));
  const clock = { now: () => 0, sleep: () => Promise.resolve() };
  const rt = createDiscoveryRuntime({ userAgent: UA, transport, resolve: tableResolver(), clock });
  return discoveryClient(rt.fetcher, 'api', rt.robots);
}

const greenhouseList = (count: number): string =>
  JSON.stringify({
    jobs: Array.from({ length: count }, (_, i) => ({
      id: 5_000_000 + i,
      title: `Engineer ${String(i)}`,
      absolute_url: `https://boards.greenhouse.io/bigco/jobs/${String(5_000_000 + i)}`,
      location: { name: 'Austin, TX' },
      updated_at: '2026-12-01T10:00:00Z',
      content: TEXT,
    })),
  });

const leverList = (count: number): string =>
  JSON.stringify(
    Array.from({ length: count }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      text: `Engineer ${String(i)}`,
      hostedUrl: `https://jobs.lever.co/bigco/${String(i)}`,
      categories: { location: 'Austin, TX' },
      descriptionPlain: TEXT,
      createdAt: 1_790_000_000_000,
    })),
  );

describe('a list larger than 5 MiB from a hiring system', () => {
  it('Greenhouse: reads all 3,000 postings of a list that decodes to over 5 MiB', async () => {
    const body = greenhouseList(3_000);
    expect(body.length).toBeGreaterThan(5 * MiB);
    const client = clientOver(gzipSync(body), {
      'content-encoding': 'gzip',
      'content-type': 'application/json',
    });
    const listed = await greenhouse.list(board('greenhouse'), client);
    expect(listed.postings).toHaveLength(3_000);
  });

  it('Lever: reads all 3,000 postings of a list that decodes to over 5 MiB', async () => {
    const body = leverList(3_000);
    expect(body.length).toBeGreaterThan(5 * MiB);
    const client = clientOver(gzipSync(body), {
      'content-encoding': 'gzip',
      'content-type': 'application/json',
    });
    const listed = await lever.list(board('lever'), client);
    expect(listed.postings).toHaveLength(3_000);
  });

  const codeOf = (p: Promise<unknown>): Promise<string | undefined> =>
    p.then(
      () => undefined,
      (err: unknown) => (err instanceof FetchPolicyError ? err.code : String(err)),
    );
  const zeros = (bytes: number) =>
    fakeTransport(() => ({
      status: 200,
      headers: { 'content-encoding': 'gzip' },
      body: gzipSync(Buffer.alloc(bytes)),
    }));

  it('still stops any other request at 5 MiB', async () => {
    const fetch = createSafeFetcher({
      transport: zeros(6 * MiB),
      resolve: tableResolver(),
      userAgent: UA,
    });
    expect(await codeOf(fetch({ url: 'https://boards-api.greenhouse.io/x' }))).toBe(
      'response_too_large',
    );
  });

  it('stops a list at the list limit, however much more the request asks for', async () => {
    const fetch = createSafeFetcher({
      transport: zeros(LIST_MAX_BYTES + MiB),
      resolve: tableResolver(),
      userAgent: UA,
    });
    const asked = { url: 'https://boards-api.greenhouse.io/x', maxBytes: 100 * LIST_MAX_BYTES };
    expect(await codeOf(fetch(asked))).toBe('response_too_large');
    const inside = createSafeFetcher({
      transport: zeros(LIST_MAX_BYTES - MiB),
      resolve: tableResolver(),
      userAgent: UA,
    });
    expect(await codeOf(inside({ ...asked, maxBytes: LIST_MAX_BYTES }))).toBeUndefined();
  });

  it('keeps the 5 MiB limit on the bytes that arrive, also for a list', async () => {
    // Bytes that do not compress: what arrives is as large as what it decodes to.
    const noise = Buffer.alloc(6 * MiB);
    for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 2_654_435_761) >>> 24;
    const transport = fakeTransport(() => ({ status: 200, body: noise }));
    const fetch = createSafeFetcher({ transport, resolve: tableResolver(), userAgent: UA });
    expect(
      await codeOf(fetch({ url: 'https://boards-api.greenhouse.io/x', maxBytes: LIST_MAX_BYTES })),
    ).toBe('response_too_large');
  });
});
