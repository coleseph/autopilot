/** T-822: the repair helpers and the https probe. */
import { describe, expect, it } from 'vitest';
import { CrawlChallengeError } from '../challenge.js';
import type { DiscoveryClient } from '../connector.js';
import type { FetchResult } from '../fetcher.js';
import { createLinkProbe, cutAtWord, safePath, shapeChanged } from '../posting-repair.js';

const answer = (status: number): FetchResult => ({
  status,
  url: 'https://careers.acme.test/',
  notModified: false,
  headers: {},
  body: Buffer.alloc(0),
  redirects: [],
});

describe('cutAtWord', () => {
  it('leaves a short text alone', () => {
    expect(cutAtWord('Engineer', 300)).toBe('Engineer');
  });
  it('cuts at the last whole word within the limit', () => {
    expect(cutAtWord('Senior Platform Engineer', 18)).toBe('Senior Platform');
  });
  it('cuts hard when there is no word boundary in the second half', () => {
    expect(cutAtWord('x'.repeat(400), 300)).toHaveLength(300);
  });
});

describe('safePath', () => {
  it('keeps field names and indexes and drops anything else', () => {
    expect(safePath(['jobs', 3, 'title'])).toBe('jobs.3.title');
    expect(safePath(['<script>alert(1)</script>', 'a b'])).toBe('scriptalert1script.ab');
    expect(safePath(['x'.repeat(500)])).toHaveLength(200);
  });
});

describe('shapeChanged', () => {
  it('needs more than half of the listing and at least five postings', () => {
    expect(shapeChanged(4, 4)).toBe(false);
    expect(shapeChanged(5, 10)).toBe(false);
    expect(shapeChanged(6, 10)).toBe(true);
    expect(shapeChanged(5, 5)).toBe(true);
    expect(shapeChanged(1, 100)).toBe(false);
  });
});

describe('createLinkProbe', () => {
  const url = (path: string) => new URL(`https://careers.acme.test${path}`);

  it('asks a host once, whatever the path', async () => {
    const seen: string[] = [];
    const client: DiscoveryClient = {
      fetch: (req) => {
        seen.push(req.url);
        return Promise.resolve(answer(200));
      },
    };
    const probe = createLinkProbe(client);
    expect(await probe.answersHttps(url('/jobs/1'))).toBe(true);
    expect(await probe.answersHttps(url('/jobs/2'))).toBe(true);
    expect(seen).toEqual(['https://careers.acme.test/jobs/1']);
  });

  it('says no on an error status, a bot check or a failed request, and never retries', async () => {
    let calls = 0;
    const failing = (how: () => Promise<FetchResult>): DiscoveryClient => ({
      fetch: () => {
        calls += 1;
        return how();
      },
    });
    for (const how of [
      () => Promise.resolve(answer(404)),
      () => Promise.reject(new CrawlChallengeError('cloudflare')),
      () => Promise.reject(new Error('socket hang up')),
    ]) {
      calls = 0;
      const probe = createLinkProbe(failing(how));
      expect(await probe.answersHttps(url('/a'))).toBe(false);
      expect(await probe.answersHttps(url('/b'))).toBe(false);
      expect(calls).toBe(1);
    }
  });

  it('lets an aborted refresh end instead of answering', async () => {
    const stop = new AbortController();
    const client: DiscoveryClient = {
      fetch: () => {
        stop.abort(new Error('board deadline'));
        return Promise.reject(new Error('aborted'));
      },
    };
    await expect(createLinkProbe(client).answersHttps(url('/a'), stop.signal)).rejects.toThrow(
      'aborted',
    );
  });
});
