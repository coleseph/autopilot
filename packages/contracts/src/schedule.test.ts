import { describe, expect, it } from 'vitest';
import {
  JOB_ERROR_CODE,
  SCHEDULED_JOBS,
  firstRunDelaySeconds,
  nextRunDelaySeconds,
} from './schedule';

const MIN = 60_000;

describe('scheduled job catalog (T-703)', () => {
  it('every job has a role, a sane cadence, a timeout under its period and an owner item', () => {
    for (const [name, s] of Object.entries(SCHEDULED_JOBS)) {
      expect(name).toMatch(/^[a-z_]{1,32}\.[a-z_]{1,48}$/);
      expect(['general', 'privacy', 'gmail']).toContain(s.role);
      // A long-poll job's period is only the pause between polls (at least 1 s); its timeout and
      // period are bounded by its stale limit instead.
      const staleAfterMs = 'staleAfterMs' in s ? s.staleAfterMs : undefined;
      if (staleAfterMs === undefined) {
        expect(s.everyMs, name).toBeGreaterThanOrEqual(MIN);
        expect(s.timeoutMs, name).toBeLessThan(s.everyMs);
      } else {
        expect(s.everyMs, name).toBeGreaterThanOrEqual(1000);
        expect(s.everyMs + s.timeoutMs, name).toBeLessThan(staleAfterMs);
      }
      expect(s.item).toMatch(/^T-\d{3,4}$/);
    }
  });

  it('next run: the period plus up to 10 % jitter, at most 5 minutes (virtual clock)', () => {
    expect(nextRunDelaySeconds(15 * MIN, 0)).toBe(900);
    expect(nextRunDelaySeconds(15 * MIN, 0.5)).toBe(945);
    expect(nextRunDelaySeconds(15 * MIN, 0.9999)).toBe(990);
    expect(nextRunDelaySeconds(24 * 60 * MIN, 0.9999)).toBe(86_400 + 300);
    // Out-of-range random values are clamped, never shorten the period.
    expect(nextRunDelaySeconds(15 * MIN, -1)).toBe(900);
    expect(nextRunDelaySeconds(15 * MIN, 7)).toBe(990);
    // Over a simulated day, a 15-minute job runs between 87 and 96 times.
    let t = 0;
    let runs = 0;
    let seed = 42;
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    while (t < 86_400) {
      t += nextRunDelaySeconds(15 * MIN, rand());
      runs += 1;
    }
    expect(runs).toBeGreaterThanOrEqual(87);
    expect(runs).toBeLessThanOrEqual(97);
  });

  it('first run is spread over at most 5 minutes', () => {
    expect(firstRunDelaySeconds(24 * 60 * MIN, 0)).toBe(0);
    expect(firstRunDelaySeconds(24 * 60 * MIN, 0.9999)).toBeLessThanOrEqual(300);
    expect(firstRunDelaySeconds(2 * MIN, 0.5)).toBe(60);
  });

  it('error codes are tokens, never messages', () => {
    expect(JOB_ERROR_CODE.test('timeout')).toBe(true);
    expect(JOB_ERROR_CODE.test('23505')).toBe(true);
    expect(JOB_ERROR_CODE.test('user a@b.c not found')).toBe(false);
  });
});
