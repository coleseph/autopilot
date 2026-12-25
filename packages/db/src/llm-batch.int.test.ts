/** Batch holds and the batch ledger (T-713 part 3, migration 0070). */
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  batchCandidates,
  loadBatchJobs,
  markJobsInBatch,
  markJobsPending,
  releaseBatchJobs,
} from './enrich-batch.js';
import {
  closeLlmBatch,
  listFinishedBatches,
  listOpenLlmBatches,
  recordLlmBatch,
} from './llm-batches.js';
import { releaseBudget, reserveSharedBudget, settleBudget } from './llm-budget.js';
import { withSystemTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  sqlState,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const TERMS = JSON.stringify({
  v: 1,
  source: 'test',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
});

describe.skipIf(DATABASE_URL === undefined)('T-713 batch holds and ledger', () => {
  let tdb: TestDatabase;
  let db: Database;
  const shared = { scope: 'llm_ledger_shared' as const, reason: 'test', trace: testTraceOrigin() };
  const batchScope = { scope: 'enrich_batch' as const, reason: 'test', trace: testTraceOrigin() };
  const DAY = 25 * 3600;
  let n = 0;
  const route = (): string => `batchRoute${String((n += 1))}`;

  const hold = (r: string, worst: number, limit = 1_000_000_000, seconds: number = DAY) =>
    withSystemTx(db, shared, (tx) =>
      reserveSharedBudget(tx, {
        route: r,
        worstMicros: worst,
        routeLimitMicros: limit,
        batchHoldSeconds: seconds,
      }),
    );
  const row = async (id: string) =>
    (
      await tdb.pool.query<{ batch: boolean; secs: number; state: string }>(
        `SELECT batch, extract(epoch FROM expires_at - now())::int AS secs, state
           FROM llm_reservations WHERE id = $1`,
        [id],
      )
    ).rows[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('holds a batch for about 25 hours and clamps the duration to 15 minutes .. 26 hours', async () => {
    const r = route();
    const a = await hold(r, 1000);
    if (!a.ok) throw new Error('expected a hold');
    const ra = await row(a.reservationId);
    expect(ra?.batch).toBe(true);
    expect(ra?.secs).toBeGreaterThan(DAY - 60);
    expect(ra?.secs).toBeLessThanOrEqual(DAY);
    const b = await hold(r, 1000, 1_000_000_000, 10 * 86_400);
    if (!b.ok) throw new Error('expected a hold');
    expect((await row(b.reservationId))?.secs).toBeLessThanOrEqual(26 * 3600);
    expect((await row(b.reservationId))?.secs).toBeGreaterThan(26 * 3600 - 60);
    const c = route();
    const short = await hold(c, 1000, 1_000_000_000, 1);
    if (!short.ok) throw new Error('expected a hold');
    expect((await row(short.reservationId))?.secs).toBeGreaterThan(800);
    expect((await row(short.reservationId))?.secs).toBeLessThanOrEqual(900);
  });

  it('allows at most two open batch holds per route and frees a slot on release', async () => {
    const r = route();
    const a = await hold(r, 1000);
    const b = await hold(r, 1000);
    if (!a.ok || !b.ok) throw new Error('expected two holds');
    const third = await hold(r, 1000);
    expect(third).toEqual({ ok: false, denied: 'batches' });
    await withSystemTx(db, shared, (tx) =>
      releaseBudget(tx, { reservationId: a.reservationId, shared: true }),
    );
    expect((await hold(r, 1000)).ok).toBe(true);
    // Another route is unaffected.
    expect((await hold(route(), 1000)).ok).toBe(true);
  });

  it('leaves the synchronous path its headroom beside two open batch holds', async () => {
    const r = route();
    await hold(r, 4_000_000, 10_000_000);
    await hold(r, 4_000_000, 10_000_000);
    const sync = await withSystemTx(db, shared, (tx) =>
      reserveSharedBudget(tx, { route: r, worstMicros: 1_000_000, routeLimitMicros: 10_000_000 }),
    );
    expect(sync.ok).toBe(true);
    // Together the holds are counted: a hold that no longer fits the day is refused as 'route'.
    expect(await hold(r, 4_000_000, 10_000_000)).toEqual({ ok: false, denied: 'batches' });
  });

  it('lets a batch hold and its settle exceed the single-call $20 bound, but not a normal one', async () => {
    const r = route();
    const big = await hold(r, 50_000_000, 100_000_000);
    if (!big.ok) throw new Error('expected a hold');
    await withSystemTx(db, shared, (tx) =>
      settleBudget(tx, {
        reservationId: big.reservationId,
        actualMicros: 30_000_000,
        shared: true,
      }),
    );
    const spent = await tdb.pool.query<{ spent_micros: string }>(
      'SELECT spent_micros FROM llm_spend_days WHERE route = $1 AND user_id IS NULL',
      [r],
    );
    expect(Number(spent.rows[0]?.spent_micros)).toBe(30_000_000);
    await expect(
      withSystemTx(db, shared, (tx) =>
        reserveSharedBudget(tx, {
          route: route(),
          worstMicros: 20_000_001,
          routeLimitMicros: 100_000_000,
        }),
      ),
    ).rejects.toThrow();
    const normal = await withSystemTx(db, shared, (tx) =>
      reserveSharedBudget(tx, { route: route(), worstMicros: 5_000, routeLimitMicros: 100_000 }),
    );
    if (!normal.ok) throw new Error('expected a hold');
    await expect(
      withSystemTx(db, shared, (tx) =>
        settleBudget(tx, {
          reservationId: normal.reservationId,
          actualMicros: 20_000_001,
          shared: true,
        }),
      ),
    ).rejects.toThrow();
  });

  it('still settles a batch hold after it expired (collection is late, the hold is not lost)', async () => {
    const r = route();
    const a = await hold(r, 10_000);
    if (!a.ok) throw new Error('expected a hold');
    await tdb.pool.query(
      "UPDATE llm_reservations SET expires_at = now() - interval '1 hour' WHERE id = $1",
      [a.reservationId],
    );
    await withSystemTx(db, shared, (tx) =>
      settleBudget(tx, { reservationId: a.reservationId, actualMicros: 7_000, shared: true }),
    );
    expect((await row(a.reservationId))?.state).toBe('settled');
    const spent = await tdb.pool.query<{ spent_micros: string }>(
      'SELECT spent_micros FROM llm_spend_days WHERE route = $1 AND user_id IS NULL',
      [r],
    );
    expect(Number(spent.rows[0]?.spent_micros)).toBe(7_000);
  });

  it('takes a batch hold only under llm_ledger_shared with no user, as the worker', async () => {
    const call = `SELECT * FROM llm_budget_reserve_shared('${route()}', 1, 5000, 90000)`;
    await asRole(tdb.pool, 'autopilot_app', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'llm_ledger_shared', true)");
      expect(await sqlState(c, call)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', randomUUID(), async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'llm_ledger_shared', true)");
      expect(await sqlState(c, call)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'enrich_batch', true)");
      expect(await sqlState(c, call)).toBe('42501');
    });
    // The per-user reserve takes no duration: there is no such overload.
    await asRole(tdb.pool, 'autopilot_worker', randomUUID(), async (c) => {
      expect(await sqlState(c, "SELECT * FROM llm_budget_reserve('r', 1, 10, 10, 90000)")).toBe(
        '42883',
      );
    });
  });

  describe('llm_batches', () => {
    it('records, lists and closes a batch once, only under enrich_batch', async () => {
      const r = route();
      const h = await hold(r, 1000);
      if (!h.ok) throw new Error('expected a hold');
      const id = await withSystemTx(db, batchScope, (tx) =>
        recordLlmBatch(tx, {
          route: r,
          providerBatchId: `msgbatch_${randomUUID().replaceAll('-', '')}`,
          reservationId: h.reservationId,
          groupId: randomUUID(),
          itemCount: 3,
        }),
      );
      const open = await withSystemTx(db, batchScope, (tx) => listOpenLlmBatches(tx, r));
      expect(open.map((b) => [b.id, b.itemCount, b.state])).toEqual([[id, 3, 'submitted']]);
      expect(await withSystemTx(db, batchScope, (tx) => closeLlmBatch(tx, id, 'collected'))).toBe(
        true,
      );
      // A second close, or an attempt to expire a collected batch, moves nothing.
      expect(await withSystemTx(db, batchScope, (tx) => closeLlmBatch(tx, id, 'expired'))).toBe(
        false,
      );
      expect(await withSystemTx(db, batchScope, (tx) => listOpenLlmBatches(tx, r))).toEqual([]);
    });

    it('is invisible to every other scope and to the app role', async () => {
      const r = route();
      await tdb.pool.query(
        `INSERT INTO llm_batches (route, provider_batch_id, reservation_id, group_id, item_count)
         VALUES ($1, $2, $3, $4, 1)`,
        [r, `msgbatch_${randomUUID().replaceAll('-', '')}`, randomUUID(), randomUUID()],
      );
      const other = await withSystemTx(
        db,
        { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
        (tx) => listOpenLlmBatches(tx, r),
      );
      expect(other).toEqual([]);
      await asRole(tdb.pool, 'autopilot_app', randomUUID(), async (c) => {
        expect(await sqlState(c, 'SELECT 1 FROM llm_batches')).toBe('42501');
      });
    });

    it('refuses a bad provider id, an oversize batch and an unknown state', async () => {
      const bad = (providerId: string, items: number, state = 'submitted') =>
        tdb.pool.query(
          `INSERT INTO llm_batches (route, provider_batch_id, reservation_id, group_id, item_count, state)
           VALUES ('r', $1, $2, $2, $3, $4)`,
          [providerId, randomUUID(), items, state],
        );
      await expect(bad('has space', 1)).rejects.toThrow();
      await expect(bad('msgbatch_ok1', 2001)).rejects.toThrow();
      await expect(bad('msgbatch_ok2', 0)).rejects.toThrow();
      await expect(bad('msgbatch_ok3', 1, 'lost')).rejects.toThrow();
    });

    it('purges only batches older than 30 days, and a purged batch frees its jobs', async () => {
      const old = await tdb.pool.query<{ id: string }>(
        `INSERT INTO llm_batches (route, provider_batch_id, reservation_id, group_id, item_count, created_at)
         VALUES ('purgeRoute', 'msgbatch_old1', $1, $1, 1, now() - interval '31 days') RETURNING id`,
        [randomUUID()],
      );
      const fresh = await tdb.pool.query<{ id: string }>(
        `INSERT INTO llm_batches (route, provider_batch_id, reservation_id, group_id, item_count)
         VALUES ('purgeRoute', 'msgbatch_new1', $1, $1, 1) RETURNING id`,
        [randomUUID()],
      );
      const oldId = old.rows[0]?.id ?? '';
      const company = await tdb.pool.query<{ id: string }>(
        "INSERT INTO companies (name) VALUES ('Purge Co') RETURNING id",
      );
      const job = await tdb.pool.query<{ id: string }>(
        `INSERT INTO jobs (title, company_id, terms_flags, content_hash, enrich_batch_id)
         VALUES ('Engineer', $1, $2::jsonb, 'purge1', $3) RETURNING id`,
        [company.rows[0]?.id, TERMS, oldId],
      );
      const purged = await withSystemTx(
        db,
        { scope: 'retention_purge', reason: 'test', trace: testTraceOrigin() },
        (tx) => tx.execute(sql`DELETE FROM llm_batches`),
      );
      expect(purged.rowCount).toBe(1);
      const left = await tdb.pool.query("SELECT id FROM llm_batches WHERE route = 'purgeRoute'");
      expect(left.rows.map((r: { id: string }) => r.id)).toEqual([fresh.rows[0]?.id]);
      const j = await tdb.pool.query<{ enrich_batch_id: string | null }>(
        'SELECT enrich_batch_id FROM jobs WHERE id = $1',
        [job.rows[0]?.id],
      );
      expect(j.rows[0]?.enrich_batch_id).toBeNull();
    });
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-713 part 3b batch job helpers', () => {
  let tdb: TestDatabase;
  let db: Database;
  const batchScope = { scope: 'enrich_batch' as const, reason: 'test', trace: testTraceOrigin() };
  const disc = { scope: 'discovery' as const, reason: 'test', trace: testTraceOrigin() };
  let titleId = '';
  let companyId = '';
  let n = 0;

  const makeJob = async (opts: {
    level?: string;
    status?: string;
    description?: string | null;
    title?: string;
    closed?: boolean;
    batch?: string | null;
    hash?: string;
  }): Promise<string> => {
    n += 1;
    const r = await tdb.pool.query<{ id: string }>(
      `INSERT INTO jobs (title, company_id, terms_flags, content_hash, title_id, description_text,
                         enrich_level, enrich_status, closed_at, enrich_batch_id)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        opts.title ?? 'Engineer',
        companyId,
        TERMS,
        opts.hash ?? `hash${String(n)}`,
        titleId,
        opts.description === undefined ? `Posting ${String(n)}` : opts.description,
        opts.level ?? 'basic',
        opts.status ?? 'done',
        opts.closed === true ? new Date() : null,
        opts.batch ?? null,
      ],
    );
    return r.rows[0]?.id ?? '';
  };
  const newBatch = async (state = 'submitted', group?: string): Promise<string> => {
    const r = await tdb.pool.query<{ id: string }>(
      `INSERT INTO llm_batches (route, provider_batch_id, reservation_id, group_id, item_count, state)
       VALUES ('extractRequirements', $1, $2, $3, 1, $4) RETURNING id`,
      [`msgbatch_${randomUUID().replaceAll('-', '')}`, randomUUID(), group ?? randomUUID(), state],
    );
    return r.rows[0]?.id ?? '';
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    const fam = await tdb.pool.query<{ id: string }>(
      "INSERT INTO title_families (name, track) VALUES ('T-713b db', 'tech') RETURNING id",
    );
    const t = await tdb.pool.query<{ id: string }>(
      "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('Batch Title', 'batch title', $1) RETURNING id",
      [fam.rows[0]?.id],
    );
    titleId = t.rows[0]?.id ?? '';
    const c = await tdb.pool.query<{ id: string }>(
      "INSERT INTO companies (name) VALUES ('Batch Co') RETURNING id",
    );
    companyId = c.rows[0]?.id ?? '';
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('selects only open, unmarked basic jobs of the demanded titles that the gateway would accept', async () => {
    const ok = await makeJob({});
    const fullCurrent = await makeJob({ level: 'full', hash: 'full-current' });
    await tdb.pool.query(
      `INSERT INTO job_enrichments (content_hash, enrichment_version, requirements, knockouts, prompt_versions, cost_usd_micros)
       VALUES ('full-current', 7, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 0)`,
    );
    await makeJob({ status: 'pending' });
    await makeJob({ closed: true });
    await makeJob({ description: null });
    await makeJob({ description: '   ' });
    await makeJob({ description: 'x'.repeat(60_001) });
    await makeJob({ title: '  ' });
    await makeJob({ batch: await newBatch() });
    const cachedHash = 'already-enriched';
    await makeJob({ hash: cachedHash });
    await tdb.pool.query(
      `INSERT INTO job_enrichments (content_hash, enrichment_version, requirements, knockouts, prompt_versions, cost_usd_micros)
       VALUES ($1, 7, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 0)`,
      [cachedHash],
    );
    const found = await withSystemTx(db, disc, (tx) => batchCandidates(tx, [titleId], 7, 50));
    expect(found.map((j) => j.id)).toEqual([ok]);
    expect(found.map((j) => j.id)).not.toContain(fullCurrent);
    expect(await withSystemTx(db, disc, (tx) => batchCandidates(tx, [], 7, 50))).toEqual([]);
    expect(await withSystemTx(db, disc, (tx) => batchCandidates(tx, [titleId], 7, 0))).toEqual([]);
  });

  it('also selects a full job whose content has no enrichment at the current version, after the basic ones', async () => {
    const stale = await makeJob({ level: 'full', hash: 'stale-v6' });
    await tdb.pool.query(
      `INSERT INTO job_enrichments (content_hash, enrichment_version, requirements, knockouts, prompt_versions, cost_usd_micros)
       VALUES ('stale-v6', 6, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 0)`,
    );
    const basic = await makeJob({});
    const found = await withSystemTx(db, disc, (tx) => batchCandidates(tx, [titleId], 7, 500));
    const ids = found.map((j) => j.id);
    expect(ids).toContain(stale);
    expect(ids.indexOf(basic)).toBeLessThan(ids.indexOf(stale));
  });

  it('releases a collected stale full job to pending so the pass rewrites it', async () => {
    const b = await newBatch('collected');
    const stale = await makeJob({ level: 'full', batch: b });
    const back = await withSystemTx(db, disc, (tx) =>
      releaseBatchJobs(tx, [stale], { upgrade: true }),
    );
    expect(back).toEqual([stale]);
    const r = await tdb.pool.query<{ enrich_status: string; enrich_level: string }>(
      'SELECT enrich_status, enrich_level FROM jobs WHERE id = $1',
      [stale],
    );
    expect(r.rows[0]).toEqual({ enrich_status: 'pending', enrich_level: 'full' });
  });

  it('marks a job once, and a marked job is no longer a candidate', async () => {
    const job = await makeJob({});
    const b = await newBatch();
    expect(await withSystemTx(db, disc, (tx) => markJobsInBatch(tx, [job], b))).toEqual([job]);
    const other = await newBatch();
    expect(await withSystemTx(db, disc, (tx) => markJobsInBatch(tx, [job], other))).toEqual([]);
    const found = await withSystemTx(db, disc, (tx) => batchCandidates(tx, [titleId], 7, 500));
    expect(found.map((j) => j.id)).not.toContain(job);
    expect((await withSystemTx(db, disc, (tx) => loadBatchJobs(tx, [b]))).map((j) => j.id)).toEqual(
      [job],
    );
  });

  it('releases a collected set to pending, and only unmarks a closed job or an expired set', async () => {
    const b = await newBatch('collected');
    const open = await makeJob({ batch: b });
    const closed = await makeJob({ batch: b, closed: true });
    const back = await withSystemTx(db, disc, (tx) =>
      releaseBatchJobs(tx, [open, closed], { upgrade: true }),
    );
    expect(back).toEqual([open]);
    const rows = await tdb.pool.query<{ id: string; enrich_status: string; marked: boolean }>(
      'SELECT id, enrich_status, enrich_batch_id IS NOT NULL AS marked FROM jobs WHERE id = ANY($1)',
      [[open, closed]],
    );
    const by = new Map(rows.rows.map((r) => [r.id, r]));
    expect(by.get(open)).toMatchObject({ enrich_status: 'pending', marked: false });
    expect(by.get(closed)).toMatchObject({ enrich_status: 'done', marked: false });

    const lost = await newBatch('expired');
    const stays = await makeJob({ batch: lost });
    expect(
      await withSystemTx(db, disc, (tx) => releaseBatchJobs(tx, [stays], { upgrade: false })),
    ).toEqual([]);
    const after = await tdb.pool.query<{ enrich_status: string; marked: boolean }>(
      'SELECT enrich_status, enrich_batch_id IS NOT NULL AS marked FROM jobs WHERE id = $1',
      [stays],
    );
    expect(after.rows[0]).toMatchObject({ enrich_status: 'done', marked: false });
  });

  it('markJobsPending touches only open, unmarked, finished jobs', async () => {
    const a = await makeJob({});
    const full = await makeJob({ level: 'full' });
    const marked = await makeJob({ batch: await newBatch() });
    expect(
      await withSystemTx(db, disc, (tx) => markJobsPending(tx, [a, full, marked])).then((ids) =>
        ids.sort(),
      ),
    ).toEqual([a, full].sort());
  });

  it('lists a finished set only when every batch of its group is closed and jobs are still marked', async () => {
    const group = randomUUID();
    const first = await newBatch('collected', group);
    const second = await newBatch('submitted', group);
    const job = await makeJob({ batch: first });
    const list = () => withSystemTx(db, batchScope, (tx) => listFinishedBatches(tx, 50));
    expect((await list()).map((f) => f.id)).not.toContain(first);
    await tdb.pool.query("UPDATE llm_batches SET state = 'collected' WHERE id = $1", [second]);
    expect((await list()).find((f) => f.id === first)).toEqual({ id: first, lost: false });
    await tdb.pool.query("UPDATE llm_batches SET state = 'expired' WHERE id = $1", [second]);
    expect((await list()).find((f) => f.id === first)).toEqual({ id: first, lost: true });
    await tdb.pool.query('UPDATE jobs SET enrich_batch_id = NULL WHERE id = $1', [job]);
    expect((await list()).map((f) => f.id)).not.toContain(first);
  });
});
