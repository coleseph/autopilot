// T-759: the wait for a place. Each try has its own step names; the wait ends as a failed launch.
import { describe, expect, it } from 'vitest';
import {
  CAP_QUICK_WAITS,
  CAP_SLOW_WAIT_MS,
  CAP_WAIT_LIMIT_MS,
  CAP_WAIT_MS,
  capWaitsMs,
  launchInTurn,
} from './cap.js';

describe('launchInTurn (T-759)', () => {
  it('returns the first answer that is not "at the cap", naming each try differently', async () => {
    const tags: string[] = [];
    const sleeps: number[] = [];
    let first = 0;
    const out = await launchInTurn(
      { sleep: (ms) => Promise.resolve(void sleeps.push(ms)) },
      1,
      (tag) => {
        tags.push(tag);
        return Promise.resolve(
          tags.length < 4 ? { kind: 'at_cap' as const } : { kind: 'launched' as const },
        );
      },
      () => (first += 1),
    );
    expect(out).toEqual({ kind: 'launched' });
    expect(tags).toEqual(['1', '1_w1', '1_w2', '1_w3']);
    expect(sleeps).toEqual([CAP_WAIT_MS, CAP_WAIT_MS, CAP_WAIT_MS]);
    expect(first).toBe(1);
  });

  it('does not wait at all when a place is free', async () => {
    const out = await launchInTurn(
      { sleep: () => Promise.reject(new Error('slept')) },
      0,
      () => Promise.resolve({ kind: 'skip' as const }),
      () => undefined,
    );
    expect(out).toEqual({ kind: 'skip' });
  });

  it('gives up as a failed launch after the limit, having slept no longer than the limit', async () => {
    let slept = 0;
    let tries = 0;
    const out = await launchInTurn(
      { sleep: (ms) => Promise.resolve(void (slept += ms)) },
      0,
      () => Promise.resolve(((tries += 1), { kind: 'at_cap' as const })),
      () => undefined,
    );
    expect(out).toEqual({ kind: 'launch_failed' });
    expect(slept).toBe(CAP_WAIT_LIMIT_MS);
    expect(tries).toBe(capWaitsMs().length + 1);
  });

  it('asks every 30 seconds at first and every two minutes after, so six hours stay under 200 tries', () => {
    const waits = capWaitsMs();
    expect(waits.slice(0, CAP_QUICK_WAITS)).toEqual(Array(CAP_QUICK_WAITS).fill(CAP_WAIT_MS));
    expect(waits.slice(CAP_QUICK_WAITS, -1).every((ms) => ms === CAP_SLOW_WAIT_MS)).toBe(true);
    expect(waits.reduce((a, b) => a + b, 0)).toBe(CAP_WAIT_LIMIT_MS);
    expect(waits.length).toBeLessThan(200);
  });
});
