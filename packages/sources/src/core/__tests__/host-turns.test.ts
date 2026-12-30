/** T-823: the share of a lane's slots one host may hold, and who gets a free slot. */
import { describe, expect, it } from 'vitest';
import { budgetFor } from '../crawl-policy.js';
import { claimFairly, hostShare, HostTurns, type ClaimFilter } from '../host-turns.js';
import { CRAWL_LANES } from '../lanes.js';

describe('hostShare', () => {
  it('gives a hiring-system API 4 of the 16 feed slots and a company host one', () => {
    expect(hostShare(CRAWL_LANES.ats_feed.slots, budgetFor('boards-api.greenhouse.io'))).toBe(4);
    expect(hostShare(CRAWL_LANES.company_site.slots, budgetFor('careers.acme.test'))).toBe(1);
  });

  it('never gives one host more than half a lane, and never less than one slot', () => {
    const fast = { windowMs: 1_000, perWindow: 50, perHour: 100_000 };
    expect(hostShare(16, fast)).toBe(8);
    expect(hostShare(2, fast)).toBe(1);
    expect(hostShare(1, fast)).toBe(1);
    // A robots.txt Crawl-delay of a minute still leaves the host one slot.
    expect(hostShare(16, budgetFor('careers.acme.test', 60_000))).toBe(1);
  });

  it('leaves room in every lane for a second host', () => {
    for (const lane of Object.values(CRAWL_LANES)) {
      const share = hostShare(lane.slots, budgetFor('boards-api.greenhouse.io'));
      expect(share).toBeLessThan(Math.max(2, lane.slots));
    }
  });
});

describe('claimFairly', () => {
  interface Board {
    readonly host: string;
  }
  /** A queue in due order; a claim takes the first board whose host is not skipped. */
  function queue(hosts: readonly string[]) {
    const due: Board[] = hosts.map((host) => ({ host }));
    const asked: (readonly string[])[] = [];
    const claim = (filter: ClaimFilter): Promise<Board[]> => {
      const skip = filter.skipHosts ?? [];
      asked.push(skip);
      const at = due.findIndex((b) => !skip.includes(b.host));
      return Promise.resolve(at < 0 ? [] : due.splice(at, 1));
    };
    return { due, asked, claim };
  }
  const hostOf = (b: Board): string => b.host;

  it('T-823 AC 1: a host with nothing running gets the free slot before the busy host', async () => {
    const q = queue(['a', 'a', 'a', 'a', 'a', 'b', 'a']);
    const turns = new HostTurns(() => 4);
    const got: string[] = [];
    for (let i = 0; i < 4; i += 1)
      got.push((await claimFairly(turns, hostOf, q.claim))?.host ?? '-');
    // `a` is first in due order, but once it holds a slot the next one goes to `b`.
    expect(got).toEqual(['a', 'b', 'a', 'a']);
  });

  it('T-823 AC 1: a host at its share gets no further slot, however many of its boards are due', async () => {
    const q = queue(Array.from({ length: 50 }, () => 'a'));
    const turns = new HostTurns(() => 4);
    const got: (string | undefined)[] = [];
    for (let i = 0; i < 6; i += 1) got.push((await claimFairly(turns, hostOf, q.claim))?.host);
    expect(got).toEqual(['a', 'a', 'a', 'a', undefined, undefined]);
    turns.give('a');
    expect((await claimFairly(turns, hostOf, q.claim))?.host).toBe('a');
    expect(turns.full()).toEqual(['a']);
  });

  it('asks once when no host is busy, and forgets a host whose slots are all given back', async () => {
    const q = queue(['a']);
    const turns = new HostTurns(() => 2);
    await claimFairly(turns, hostOf, q.claim);
    expect(q.asked).toEqual([[]]);
    expect(turns.busy()).toEqual(['a']);
    turns.give('a');
    turns.give('a');
    expect(turns.busy()).toEqual([]);
  });
});
