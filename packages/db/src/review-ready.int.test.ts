/**
 * T-718 §4.1 on real Postgres: a transition into awaiting_review (review lane) or auto_ready (auto
 * lane) reports the seconds since the application entered queued, and only after the transaction
 * commits. A rolled-back transition reports nothing; with no observer nothing is read. Also covers
 * the afterCommit hook itself.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { applyTransition } from './applications.js';
import { type Database } from './client.js';
import { observeReviewReady, type ReviewReadyLane } from './review-ready.js';
import { afterCommit, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('accept-to-review latency (T-718 §4.1)', () => {
  let tdb: TestDatabase;
  let db: Database;
  const user = randomUUID();
  const actor = `user:${user}` as const;
  const trace = testTraceOrigin('b'.repeat(32));
  const seen: { lane: ReviewReadyLane; seconds: number; inTx: boolean }[] = [];
  let inTx = false;

  const newApp = async (lane: string) =>
    (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'matched', $2, 'greenhouse') RETURNING id",
        [user, lane],
      )
    ).rows[0]?.id as string;
  const run = (id: string, event: Parameters<typeof applyTransition>[1]['event']) =>
    withUserTx(db, user, async (tx) => {
      inTx = true;
      try {
        return await applyTransition(tx, { applicationId: id, event, actor, trace });
      } finally {
        inTx = false;
      }
    });
  // application_events is append-only, so the wait is real (and short).
  const sleep = (ms: number) =>
    new Promise<void>((r) => {
      setTimeout(r, ms);
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'rr@example.test',
    ]);
    observeReviewReady((lane, seconds) => seen.push({ lane, seconds, inTx }));
  });
  afterAll(async () => {
    observeReviewReady(null);
    await tdb.drop();
  });
  afterEach(() => {
    seen.length = 0;
  });

  it('reports review and auto latencies from the queued entry, after commit', async () => {
    const review = await newApp('one_tap');
    for (const e of ['queue', 'start_draft', 'draft_ready'] as const) await run(review, e);
    await sleep(1100);
    expect(seen).toEqual([]);
    await run(review, 'route_to_lane');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.lane).toBe('review');
    expect(seen[0]?.seconds).toBeGreaterThanOrEqual(1);
    expect(seen[0]?.seconds).toBeLessThan(30);
    expect(seen[0]?.inTx).toBe(false);

    const auto = await newApp('auto');
    for (const e of ['queue', 'start_draft', 'draft_ready'] as const) await run(auto, e);
    await run(auto, 'route_to_lane');
    expect(seen[1]?.lane).toBe('auto');
    expect(seen[1]?.seconds).toBeGreaterThanOrEqual(0);
    expect(seen[1]?.seconds).toBeLessThan(seen[0]?.seconds ?? 0);
  });

  it('a transition that rolls back reports nothing', async () => {
    const id = await newApp('one_tap');
    for (const e of ['queue', 'start_draft', 'draft_ready'] as const) await run(id, e);
    await expect(
      withUserTx(db, user, async (tx) => {
        await applyTransition(tx, { applicationId: id, event: 'route_to_lane', actor, trace });
        throw new Error('later step failed');
      }),
    ).rejects.toThrow('later step failed');
    expect(seen).toEqual([]);
    const state = await tdb.pool.query<{ state: string }>(
      'SELECT state FROM applications WHERE id = $1',
      [id],
    );
    expect(state.rows[0]?.state).toBe('drafted');
  });

  it('afterCommit runs after commit, never on rollback, and is dropped outside a transaction', async () => {
    const order: string[] = [];
    await withUserTx(db, user, () => {
      afterCommit(() => order.push('after'));
      order.push('in');
      return Promise.resolve();
    });
    await withUserTx(db, user, () => {
      afterCommit(() => {
        throw new Error('observer bug');
      });
      afterCommit(() => order.push('second'));
      return Promise.resolve();
    });
    await withUserTx(db, user, () => {
      afterCommit(() => order.push('never'));
      return Promise.reject(new Error('rolled back'));
    }).catch(() => undefined);
    expect(order).toEqual(['in', 'after', 'second']);
    expect(afterCommit(() => order.push('outside'))).toBe(false);
    expect(order).not.toContain('outside');
  });
});
