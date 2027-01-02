/**
 * T-759: the route an `auto_ready` application takes in the worker. The order itself is
 * `explainSendRoute`'s table (packages/core); this checks the worker's reading of it and that
 * every failed read is closed.
 */
import { describe, expect, it } from 'vitest';
import { chooseLaunchRoute, type RouteReads } from './route.js';

const NOW = new Date('2027-01-01T12:00:00Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

function reads(o: {
  killed?: boolean | 'throws';
  runner?: boolean | 'throws';
  browser?: Date | null | 'throws';
}): RouteReads & { asked: string[] } {
  const asked: string[] = [];
  const answer = <T>(name: string, v: T | 'throws'): Promise<T> => {
    asked.push(name);
    return v === 'throws' ? Promise.reject(new Error('read failed')) : Promise.resolve(v);
  };
  return {
    asked,
    killed: () => answer('killed', o.killed ?? false),
    runnerOpen: () => answer('runner', o.runner ?? false),
    browserSeenAt: () => answer('browser', o.browser ?? null),
    now: () => NOW,
  };
}

describe('chooseLaunchRoute', () => {
  it('T-759 AC 1: the runner goes first on each system, also when a browser is paired and fresh', async () => {
    for (const vendor of ['greenhouse', 'lever', 'ashby'] as const) {
      const r = reads({ runner: true, browser: minutesAgo(1) });
      expect(await chooseLaunchRoute(vendor, r)).toBe('runner');
      // The browser is not even asked when the runner may send.
      expect(r.asked).toEqual(['killed', 'runner']);
    }
  });

  it('T-759 AC 2: a closed switch and a switch that cannot be read are both closed', async () => {
    expect(await chooseLaunchRoute('lever', reads({ runner: false }))).toBe('closed');
    expect(await chooseLaunchRoute('lever', reads({ runner: 'throws' }))).toBe('closed');
    // A browser read that fails opens nothing either.
    expect(await chooseLaunchRoute('ashby', reads({ runner: false, browser: 'throws' }))).toBe(
      'closed',
    );
  });

  it('the person’s browser takes it only where the runner may not send', async () => {
    expect(await chooseLaunchRoute('greenhouse', reads({ browser: minutesAgo(2) }))).toBe(
      'browser',
    );
    // Paired but away: it still waits for that browser; nothing of ours sends meanwhile.
    expect(await chooseLaunchRoute('greenhouse', reads({ browser: minutesAgo(90) }))).toBe(
      'browser',
    );
  });

  it('the kill switch comes before every route, and a failed read of it counts as on', async () => {
    const on = reads({ killed: true, runner: true, browser: minutesAgo(1) });
    expect(await chooseLaunchRoute('greenhouse', on)).toBe('killed');
    expect(on.asked).toEqual(['killed']);
    expect(await chooseLaunchRoute('greenhouse', reads({ killed: 'throws', runner: true }))).toBe(
      'killed',
    );
  });

  it('a host on no hiring system’s list goes to the runner’s own refusal only when its gate is open', async () => {
    expect(await chooseLaunchRoute(undefined, reads({ runner: true }))).toBe('runner');
    expect(await chooseLaunchRoute(undefined, reads({ runner: false }))).toBe('closed');
    expect(await chooseLaunchRoute(undefined, reads({ browser: minutesAgo(1) }))).toBe('browser');
  });
});
