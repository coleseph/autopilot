import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { CLOSE_AFTER_HOURS } from '../../../packages/db/src/job-closure.js';
import {
  closeJobByRemovingPosting,
  expectedAfterClosure,
  type ApplicationClosureState,
  type ClosureDb,
} from './closure.js';

const pool = { query: () => Promise.resolve({ rows: [] }) } as unknown as Pool;
const remaining = [
  { id: '2', title: 'Office Manager', description: 'x', applyUrl: 'https://127.0.0.1:4443/x' },
];

/** A board that lists on each makeBoardDue: one absence marks, a backdated one closes. */
function fakeDb(initial: ApplicationClosureState, raiseOnClose: boolean) {
  const calls: string[] = [];
  let missing = 0;
  let backdated = false;
  let closed = false;
  let app = initial;
  const db: ClosureDb = {
    pool,
    makeBoardDue: (id) => {
      calls.push(`due ${id}`);
      if (missing === 0) missing = 1;
      else if (backdated) {
        closed = true;
        if (raiseOnClose) app = { state: 'needs_you', reason: 'job_closed' };
      }
      return Promise.resolve();
    },
    backdateAbsence: (id, hours) => {
      calls.push(`backdate ${id} ${String(hours)}`);
      backdated = true;
      return Promise.resolve();
    },
    job: () => Promise.resolve({ missingCount: missing, closed }),
    application: () => Promise.resolve(app),
  };
  return { db, calls };
}

describe('T-728 step 8: job closure driver', () => {
  it('moves only pre-submit applications (T-706 part 2)', () => {
    expect(expectedAfterClosure('approved')).toBe('needs_you_job_closed');
    expect(expectedAfterClosure('awaiting_review')).toBe('needs_you_job_closed');
    expect(expectedAfterClosure('submitted')).toBe('unchanged');
    expect(expectedAfterClosure('acknowledged')).toBe('unchanged');
  });

  it('drops the posting, lists twice with the absence backdated, and waits for needs_you', async () => {
    const { db, calls } = fakeDb({ state: 'approved', reason: null }, true);
    const sets: unknown[] = [];
    const out = await closeJobByRemovingPosting({
      db,
      boards: { set: (...a) => sets.push(a) },
      board: { id: 'b1', vendor: 'greenhouse', token: 'initrode' },
      jobId: 'j1',
      remaining,
      applicationId: 'a1',
      timeoutMs: 2_000,
    });
    expect(sets).toEqual([['greenhouse', 'initrode', remaining]]);
    expect(calls).toEqual(['due b1', `backdate j1 ${String(CLOSE_AFTER_HOURS)}`, 'due b1']);
    expect(out).toEqual({
      before: { state: 'approved', reason: null },
      after: { state: 'needs_you', reason: 'job_closed' },
      expected: 'needs_you_job_closed',
    });
  });

  it('leaves a submitted application as it was', async () => {
    const { db } = fakeDb({ state: 'acknowledged', reason: 'email_ack' }, false);
    const out = await closeJobByRemovingPosting({
      db,
      boards: { set: () => undefined },
      board: { id: 'b1', vendor: 'greenhouse', token: 'initrode' },
      jobId: 'j1',
      remaining,
      applicationId: 'a1',
      timeoutMs: 2_000,
    });
    expect(out.expected).toBe('unchanged');
    expect(out.after).toEqual(out.before);
  });

  it('names the stuck wait when the job never closes', async () => {
    const db: ClosureDb = {
      pool,
      makeBoardDue: () => Promise.resolve(),
      backdateAbsence: () => Promise.resolve(),
      job: () => Promise.resolve({ missingCount: 1, closed: false }),
      application: () => Promise.resolve({ state: 'approved', reason: null }),
    };
    const err = await closeJobByRemovingPosting({
      db,
      boards: { set: () => undefined },
      board: { id: 'b1', vendor: 'greenhouse', token: 'initrode' },
      jobId: 'j1',
      remaining,
      applicationId: 'a1',
      timeoutMs: 100,
    }).catch((e: unknown) => e);
    expect((err as Error).message).toContain('stuck at "job closed"');
  });
});
