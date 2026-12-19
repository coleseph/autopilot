import { describe, expect, it } from 'vitest';
import { assertNotLocked, lockSeconds, recordFailure, RULES } from '../../src/auth/lockout';
import { createTestAuth } from '../auth-helpers';

describe('lockSeconds', () => {
  it('doubles from 15 minutes and caps at 4 hours', () => {
    expect([1, 2, 3, 4, 5, 9].map(lockSeconds)).toEqual([900, 1800, 3600, 7200, 14400, 14400]);
  });
});

describe('lockout counters', () => {
  const rule = RULES.stepUpVerify;
  const run = async (n: number) => {
    const t = createTestAuth();
    const locks: number[] = [];
    for (let i = 0; i < n; i++)
      await recordFailure(t.services, rule, 'user-1', (s) => {
        locks.push(s);
        return Promise.resolve();
      });
    return { t, locks };
  };

  it('locks after the limit, reports once, and unlocks after the duration', async () => {
    const { t, locks } = await run(rule.limit + 1);
    expect(locks).toEqual([900]);
    await expect(assertNotLocked(t.services, rule, 'user-1')).rejects.toMatchObject({
      code: 'rate_limited',
    });
    t.advance(901_000);
    await expect(assertNotLocked(t.services, rule, 'user-1')).resolves.toBeUndefined();
  });

  it('does not lock at the limit and is per subject', async () => {
    const { t, locks } = await run(rule.limit);
    expect(locks).toEqual([]);
    await expect(assertNotLocked(t.services, rule, 'user-1')).resolves.toBeUndefined();
    await expect(assertNotLocked(t.services, rule, 'user-2')).resolves.toBeUndefined();
  });

  it('a repeat lock is longer', async () => {
    const { t } = await run(rule.limit + 1);
    t.advance(901_000);
    const locks: number[] = [];
    for (let i = 0; i < rule.limit + 1; i++)
      await recordFailure(t.services, rule, 'user-1', (s) => {
        locks.push(s);
        return Promise.resolve();
      });
    expect(locks).toEqual([1800]);
  });
});
