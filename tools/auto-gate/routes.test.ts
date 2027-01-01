import { describe, expect, it } from 'vitest';
import { describeRoutes, routeGaps, type RouteExport } from './routes.ts';

const base: RouteExport = {
  ats: 'greenhouse',
  route: 'runner',
  audience: 'owner',
  passiveChecks: false,
  closedReason: null,
  ownerSet: true,
  deployedCommit: 'a'.repeat(40),
  census: { sample: 200, measuredOn: '2026-12-20', ok: true },
  runs: { counted: 20, ok: 20, passive: 0 },
  reviewOk: true,
  recordComplete: true,
  health: { at: '2026-12-30T04:00:00.000Z', decision: 'insufficient_sample' },
  heldSince: null,
};
const file = (...routes: RouteExport[]) => ({ exportedAt: '2026-12-31T00:00:00.000Z', routes });

describe('gate.ts routes (T-959 part 3)', () => {
  it('names every missing part of a record', () => {
    expect(routeGaps(base)).toEqual([]);
    expect(
      routeGaps({
        ...base,
        ownerSet: false,
        deployedCommit: null,
        census: null,
        runs: { counted: 20, ok: 19, passive: 0 },
        reviewOk: false,
      }),
    ).toEqual([
      'no pilot owner is set',
      'no deployed commit is recorded',
      'no census',
      'watched runs: 19 ok of the last 20, needs 20',
      'no review of the deployed commit after the last watched run',
    ]);
    expect(
      routeGaps({ ...base, census: { sample: 120, measuredOn: '2026-12-20', ok: false } }),
    ).toEqual(['census of 120 forms on 2026-12-20 does not count']);
  });

  it('prints one line per route and no problem for a closed or owner-only route', () => {
    const closed = {
      ...base,
      route: 'extension',
      audience: 'nobody' as const,
      closedReason: 'operator',
      recordComplete: false,
      reviewOk: false,
    };
    const out = describeRoutes(file(base, closed));
    expect(out.lines).toEqual([
      'greenhouse runner: open to owner; record complete',
      'greenhouse extension: closed (operator); record not complete: no review of the deployed commit after the last watched run',
    ]);
    expect(out.problems).toEqual([]);
  });

  it('fails on a route open to everyone without its record, and on a held route', () => {
    const out = describeRoutes(
      file(
        { ...base, audience: 'everyone', recordComplete: false, reviewOk: false },
        { ...base, ats: 'lever', heldSince: '2026-12-29T00:00:00.000Z' },
      ),
    );
    expect(out.problems).toEqual([
      'greenhouse runner is open to everyone without a complete record',
      'lever runner is held: the daily health check has stopped',
    ]);
    expect(out.lines[1]).toContain('HELD since 2026-12-29T00:00:00.000Z');
  });

  it('refuses a file that is not an export', () => {
    expect(() => describeRoutes({ routes: [{ ats: 'greenhouse' }] })).toThrow();
    expect(() => describeRoutes(file({ ...base, audience: 'all' as never }))).toThrow();
  });
});
