/**
 * A large employer's whole list in one answer (found by the T-832 crawl rehearsal). Greenhouse and
 * Lever send every posting with its description in one unpaged list. At about 4 KB a posting, a
 * board over about 1,200 postings is over the 5 MiB a response may decode to, so the board failed
 * on every read and none of its jobs was ever stored.
 */
import { Readable } from 'node:stream';
import { setImmediate as turn } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { discoveryClient, type BoardRef } from '../../core/connector.js';
import { createSafeFetcher, LIST_MAX_BYTES } from '../../core/fetcher.js';
import { LARGE_LISTS_AT_ONCE, largeListPlaces } from '../../core/large-lists.js';
import { FetchPolicyError } from '../../core/net-policy.js';
import { ABANDONED_RETRY_MS, HostBudgetExhausted } from '../../core/politeness.js';
import { createDiscoveryRuntime } from '../../core/runtime.js';
import { fakeTransport, tableResolver, UA } from '../../core/__tests__/fakes.js';
import { greenhouseConnector as greenhouse } from '../greenhouse.js';
import { leverConnector as lever } from '../lever.js';
import { recruiteeConnector as recruitee } from '../recruitee.js';

const MiB = 1024 * 1024;
/** These tests are about size. The 15 s a request gets run on the real clock, and a busy test machine used them up. */
const SLOW_MACHINE_MS = 60_000;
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
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport,
    resolve: tableResolver(),
    clock,
    limits: { timeoutMs: SLOW_MACHINE_MS },
  });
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

const recruiteeList = (count: number): Buffer =>
  Buffer.from(
    JSON.stringify({
      offers: Array.from({ length: count }, (_, i) => ({
        id: 7_000_000 + i,
        title: `Engineer ${String(i)}`,
        careers_url: `https://bigco.recruitee.com/o/engineer-${String(i)}`,
        location: 'Austin, TX',
        description: TEXT,
      })),
    }),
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

  /**
   * Sixteen boards, each on its employer's own host (a host of its own admits two requests at a
   * time, so one hiring system's host never has sixteen), whose lists arrive in 1 MiB pieces. `over` holds the boards whose read went on
   * past 5 MiB and whose postings are not built yet: what a worker has in memory several times.
   */
  function sixteen(body: Buffer) {
    const over = new Set<string>();
    const cut = new Set<string>();
    let peak = 0;
    const requests = new Map<string, number>();
    // A stream hands on a few pieces before its reader has taken them, so a read that stopped at
    // 5 MiB may have been asked for the pieces up to 8 MiB. Asked for more, it went on.
    const wentOn = 9 * MiB;
    const transport = fakeTransport((req) => {
      const slug = req.url.hostname.split('.')[0] ?? '';
      requests.set(slug, (requests.get(slug) ?? 0) + 1);
      async function* pieces() {
        let at = 0;
        try {
          for (; at < body.length; at += MiB) {
            if (at >= wentOn) {
              over.add(slug);
              peak = Math.max(peak, over.size);
            }
            await turn();
            yield body.subarray(at, at + MiB);
          }
        } finally {
          if (at < body.length) cut.add(slug);
        }
      }
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: () => Readable.from(pieces(), { objectMode: false, highWaterMark: 1 }),
      };
    });
    // The host's own limit lets two requests start a second: time passes while a read sleeps.
    let now = 0;
    const clock = {
      now: () => now,
      sleep: async (ms: number) => {
        await turn();
        now += ms;
      },
    };
    const rt = createDiscoveryRuntime({
      userAgent: UA,
      transport,
      resolve: tableResolver(),
      clock,
      limits: { maxWireBytes: LIST_MAX_BYTES, timeoutMs: SLOW_MACHINE_MS },
    });
    const read = (i: number, signal?: AbortSignal, deadlineAtMs?: number) => {
      const slug = `bigco${String(i)}`;
      const client = discoveryClient(rt.fetcher, 'api', rt.robots, deadlineAtMs);
      return recruitee
        .list({ ...board('recruitee'), slug }, client, signal)
        .finally(() => over.delete(slug));
    };
    return { read, requests, cut, peak: () => peak };
  }

  it('16 large lists at once: no more than two are held, and all 16 are read', async () => {
    const body = recruiteeList(3_000);
    expect(body.length).toBeGreaterThan(11 * MiB);
    const rig = sixteen(body);
    const lists = await Promise.all(Array.from({ length: 16 }, (_, i) => rig.read(i)));
    expect(lists.map((l) => l.postings.length)).toEqual(Array.from({ length: 16 }, () => 3_000));
    expect(rig.peak()).toBe(LARGE_LISTS_AT_ONCE);
    expect(largeListPlaces.held).toBe(0);
    // Two were read in one request; the others asked again once they had a place.
    expect([...rig.requests.values()].sort()).toEqual([
      1,
      1,
      ...Array.from({ length: 14 }, () => 2),
    ]);
  });

  it('a large list abandoned while it waits is given back with a due time, not failed', async () => {
    const rig = sixteen(recruiteeList(3_000));
    const stop = new AbortController();
    const first = [rig.read(0), rig.read(1)];
    const waiting = rig.read(2, stop.signal, 90_000).catch((err: unknown) => err);
    // The third read is refused at 5 MiB while the first two still arrive; then its refresh ends.
    while (!rig.cut.has('bigco2')) await turn();
    stop.abort(new Error('board deadline'));
    const err = await waiting;
    expect(err).toBeInstanceOf(HostBudgetExhausted);
    expect(err).toMatchObject({ reason: 'waiting', retryAtMs: 90_000 + ABANDONED_RETRY_MS });
    await Promise.all(first);
    expect(rig.requests.get('bigco2')).toBe(1);
    expect(largeListPlaces.held).toBe(0);
  });

  it('16 lists under 5 MiB at once take no place and are read in one request each', async () => {
    const rig = sixteen(recruiteeList(300));
    const lists = await Promise.all(Array.from({ length: 16 }, (_, i) => rig.read(i)));
    expect(lists.every((l) => l.postings.length === 300)).toBe(true);
    expect(rig.peak()).toBe(0);
    expect([...rig.requests.values()]).toEqual(Array.from({ length: 16 }, () => 1));
  });
});
