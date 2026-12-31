/**
 * T-715 integration tests (real Postgres 16): a user transaction opens with one setup round trip,
 * each hot read uses its new index, and the queue window pages by keyset without losing rows.
 */
import { OUTBOX_PAYLOADS, type OutboxTopic } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.js';
import { titleCandidates } from './match-repo.js';
import { claimOutbox } from './outbox.js';
import { loadQueueCandidates, QUEUE_WINDOW } from './queue.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';
import { seedHotPaths, type SeededIds } from './__tests__/seed-hot-paths.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('T-715 database hot paths', () => {
  let tdb: TestDatabase;
  let db: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  let ids: SeededIds;
  const NOW = new Date();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app', { max: 1 });
    wdb = await loginDatabase(tdb, 'worker', { max: 1 });
    ids = await seedHotPaths(tdb.pool, {
      jobs: 6000,
      users: 3,
      matchesPerProfile: 1500,
      titles: 12,
    });
  }, 120_000);
  afterAll(async () => {
    await tdb.drop();
  });

  async function indexScans(name: string): Promise<number> {
    await tdb.pool.query('SELECT pg_stat_force_next_flush()');
    const r = await tdb.pool.query<{ n: string }>(
      'SELECT coalesce(sum(idx_scan), 0)::text AS n FROM pg_stat_user_indexes WHERE indexrelname = $1',
      [name],
    );
    return Number(r.rows[0]?.n ?? 0);
  }

  /**
   * The code under test runs on the logins' own single-connection pools, so its index-scan counters
   * sit in that backend until it flushes. Flush from the same connection (`max: 1`), after the run.
   */
  async function flush(handle: Database): Promise<void> {
    await handle.execute(sql`SELECT pg_stat_force_next_flush()`);
    await handle.execute(sql`SELECT 1`);
  }

  async function usesIndex(
    name: string,
    run: () => Promise<unknown>,
    handle: Database = db,
  ): Promise<boolean> {
    const before = await indexScans(name);
    await run();
    await flush(handle);
    return (await indexScans(name)) > before;
  }

  it('a user transaction opens with one setup statement and runs as autopilot_app', async () => {
    const seen: string[] = [];
    const connect = tdb.pool.connect.bind(tdb.pool) as () => Promise<pg.PoolClient>;
    const spied = Object.create(tdb.pool) as pg.Pool;
    (spied as unknown as { connect: () => Promise<pg.PoolClient> }).connect = async () => {
      const client = await connect();
      const query = client.query.bind(client) as (...a: unknown[]) => unknown;
      (client as unknown as { query: unknown }).query = (...a: unknown[]) => {
        const first = a[0];
        seen.push(typeof first === 'string' ? first : ((first as { text?: string }).text ?? ''));
        return query(...a);
      };
      return client;
    };
    const spyDb = createDatabase(spied);
    const userId = ids.userIds[0] as string;
    let before = 0;
    const who = await withUserTx(spyDb, userId, async (tx) => {
      before = seen.length;
      const r = await tx.execute<{ u: string; id: string }>(
        sql`SELECT current_user AS u, current_setting('app.user_id') AS id`,
      );
      return r.rows[0];
    });
    expect(who).toEqual({ u: 'autopilot_app', id: userId });
    // BEGIN plus exactly one setup statement ran before the callback.
    expect(before).toBe(2);
    expect(seen[1]).toContain("set_config('role'");
  });

  it('a system transaction sets role, scope and user in one statement', async () => {
    const userId = ids.userIds[0] as string;
    const forUser = await withSystemTx(
      wdb,
      { scope: 'gmail_sync', userId, reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        tx.execute<{ u: string; s: string; id: string }>(
          sql`SELECT current_user AS u, current_setting('app.system_scope') AS s, current_setting('app.user_id') AS id`,
        ),
    );
    expect(forUser.rows[0]).toEqual({ u: 'autopilot_worker', s: 'gmail_sync', id: userId });
    const subjectless = await withSystemTx(
      wdb,
      { scope: 'outbox_drain', reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        tx.execute<{ u: string; id: string }>(
          sql`SELECT current_user AS u, coalesce(current_setting('app.user_id', true), '') AS id`,
        ),
    );
    expect(subjectless.rows[0]).toEqual({ u: 'autopilot_worker', id: '' });
  });

  it('title recall uses jobs_title_recall_full_idx', async () => {
    const titleIds = ids.titleIds.slice(0, 2);
    const used = await usesIndex('jobs_title_recall_full_idx', () =>
      withUserTx(db, ids.userIds[0] as string, (tx) =>
        titleCandidates(tx, titleIds, 50, ids.userIds[0] as string),
      ),
    );
    expect(used).toBe(true);
  });

  it('the queue list uses matches_queue_idx and returns the best fit first', async () => {
    const userId = ids.userIds[0] as string;
    const profileId = ids.profileIds[0] as string;
    let rows: Awaited<ReturnType<typeof loadQueueCandidates>> = [];
    const used = await usesIndex('matches_queue_idx', async () => {
      rows = await withUserTx(db, userId, (tx) => loadQueueCandidates(tx, userId, profileId, NOW));
    });
    expect(used).toBe(true);
    expect(rows.length).toBe(QUEUE_WINDOW);
    const fits = rows.map((r) => r.fit);
    expect([...fits].sort((a, b) => b - a)).toEqual(fits);
  });

  it('keyset windows page without gaps or repeats', async () => {
    const userId = ids.userIds[1] as string;
    const profileId = ids.profileIds[1] as string;
    const seen = new Set<string>();
    let after: { fit: number; jobId: string } | undefined;
    for (let i = 0; i < 3; i++) {
      const page = await withUserTx(db, userId, (tx) =>
        loadQueueCandidates(tx, userId, profileId, NOW, 40, after),
      );
      expect(page).toHaveLength(40);
      for (const r of page) {
        expect(seen.has(r.matchId)).toBe(false);
        seen.add(r.matchId);
      }
      const last = page[page.length - 1];
      after = { fit: last?.fit ?? 0, jobId: last?.jobId ?? '' };
    }
    const whole = await withUserTx(db, userId, (tx) =>
      loadQueueCandidates(tx, userId, profileId, NOW, 120),
    );
    expect(new Set(whole.map((r) => r.matchId))).toEqual(seen);
  });

  it('the outbox claim uses a pending-row index', async () => {
    const topic = Object.keys(OUTBOX_PAYLOADS)[0] as OutboxTopic;
    await tdb.pool.query(
      `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, available_at)
       SELECT $1, $2, '{}'::jsonb, 'bench-' || g, 'pending', now() - interval '1 minute'
       FROM generate_series(1, 5000) g`,
      [ids.userIds[0], topic],
    );
    await tdb.pool.query('ANALYZE outbox');
    const before =
      (await indexScans('outbox_claim_topic_idx')) + (await indexScans('outbox_pending_idx'));
    await withSystemTx(
      wdb,
      { scope: 'outbox_drain', reason: 'test', trace: testTraceOrigin() },
      (tx) => claimOutbox(tx, 20, [topic]),
    );
    await flush(wdb);
    const after =
      (await indexScans('outbox_claim_topic_idx')) + (await indexScans('outbox_pending_idx'));
    expect(after).toBeGreaterThan(before);
  });
});
