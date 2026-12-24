import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { StuckError, waitFor } from './wait.js';

const pool = {
  query: () =>
    Promise.resolve({ rows: [{ topic: 'workflow.draft', status: 'pending', n: '1', err: null }] }),
} as unknown as Pool;

describe('waitFor (T-728 AC 3)', () => {
  it('names the step, the last state and the pending outbox topics when stuck', async () => {
    const err = await waitFor('draft ready for review', {
      pool,
      timeoutMs: 50,
      everyMs: 10,
      probe: () => Promise.resolve({ done: false, seen: 'application in drafting' }),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StuckError);
    expect((err as Error).message).toContain('stuck at "draft ready for review"');
    expect((err as Error).message).toContain('application in drafting');
    expect((err as Error).message).toContain('workflow.draft (pending x1)');
  });

  it('returns the value once done', async () => {
    let n = 0;
    const v = await waitFor('count', {
      pool,
      everyMs: 1,
      probe: () => Promise.resolve({ done: ++n === 3, seen: String(n), value: n }),
    });
    expect(v).toBe(3);
  });
});
