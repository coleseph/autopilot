/**
 * T-705 section 5 on real Postgres: app_match_fanout turns edits and newly enriched jobs into at
 * most one edit run and one cycle run per profile per database hour, skips inactive and over-budget users, never
 * parks a profile behind a lost run (2 h escape), and answers only the `match_fanout` scope.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { matchFanoutBatch, type MatchFanoutCounts } from './match-fanout.js';
import { withSystemTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  sqlState,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const TERMS = JSON.stringify({
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
});
const LIMIT = 1_000_000;

describe.skipIf(DATABASE_URL === undefined)('match fan-out (T-705 section 5)', () => {
  let tdb: TestDatabase;
  let db: Database;
  let title = '';
  let company = '';
  let n = 0;

  const q = async <T extends object = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ) => (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;
  const one = async (text: string, values: unknown[] = []): Promise<string> => {
    const id = (await q<{ id: string }>(text, values))[0]?.id;
    if (id === undefined) throw new Error('no row');
    return id;
  };
  const fanout = (
    batch = 500,
    scope: 'match_fanout' | 'job_closure' = 'match_fanout',
  ): Promise<MatchFanoutCounts> =>
    withSystemTx(db, { scope, reason: 'test', trace: testTraceOrigin() }, (tx) =>
      matchFanoutBatch(tx, { batch, inactiveDays: 30, userLimitMicros: LIMIT }),
    );

  /** A user and one profile on `title`. Times are SQL expressions relative to now(). */
  const seed = async (o: {
    active?: string | null;
    status?: string;
    requested?: string;
    enqueued?: string;
    matched?: string;
  }): Promise<{ user: string; profile: string }> => {
    n += 1;
    const active = o.active === undefined ? 'now()' : (o.active ?? 'NULL');
    const user = await one(
      `INSERT INTO users (workos_user_id, email, status, last_active_at)
       VALUES ($1, $2, $3, ${active}) RETURNING id`,
      [`w_fan_${String(n)}`, `fan${String(n)}@x.test`, o.status ?? 'active'],
    );
    const profile = await one(
      `INSERT INTO profiles (user_id, name, match_requested_at, match_enqueued_at, last_matched_at)
       VALUES ($1, 'P', ${o.requested ?? 'NULL'}, ${o.enqueued ?? 'NULL'}, ${o.matched ?? 'NULL'})
       RETURNING id`,
      [user],
    );
    await q('INSERT INTO profile_titles (user_id, profile_id, title_id) VALUES ($1, $2, $3)', [
      user,
      profile,
      title,
    ]);
    return { user, profile };
  };
  const job = (enriched: string, extra: { closed?: boolean; status?: string } = {}) =>
    one(
      `INSERT INTO jobs (title, title_id, company_id, terms_flags, content_hash, enrich_status,
                         enriched_at, closed_at)
       VALUES ('Engineer', $1, $2, $3::jsonb, $4, $5, ${enriched}, ${extra.closed === true ? 'now()' : 'NULL'})
       RETURNING id`,
      [title, company, TERMS, randomUUID(), extra.status ?? 'done'],
    );
  const rows = (profile: string) =>
    q<{ idempotency_key: string; payload: unknown; user_id: string; topic: string }>(
      `SELECT idempotency_key, payload, user_id, topic FROM outbox
        WHERE idempotency_key LIKE 'match_profile:' || $1 || ':%' ORDER BY created_at`,
      [profile],
    );
  const enqueuedAt = async (profile: string) =>
    (
      await q<{ t: Date | null }>('SELECT match_enqueued_at AS t FROM profiles WHERE id = $1', [
        profile,
      ])
    )[0]?.t ?? null;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    const fam = await one(
      "INSERT INTO title_families (name, track) VALUES ('Fan-out', 'tech') RETURNING id",
    );
    title = await one(
      "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('Fan Engineer', 'fan engineer', $1) RETURNING id",
      [fam],
    );
    company = await one("INSERT INTO companies (name) VALUES ('Fan Co') RETURNING id");
  });
  beforeEach(async () => {
    // Each test sees only its own profiles and jobs.
    await q('UPDATE profiles SET archived_at = now() WHERE archived_at IS NULL');
    await q('UPDATE jobs SET closed_at = now() WHERE closed_at IS NULL');
    await q("DELETE FROM outbox WHERE topic = 'workflow.match_profile'");
    await q('DELETE FROM llm_spend_days');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('an edit gives one run per profile per hour, keyed on the database hour (AC 1)', async () => {
    const { user, profile } = await seed({});
    // Five edits in the hour, then two ticks: one row.
    for (let i = 0; i < 5; i++)
      await q('UPDATE profiles SET match_requested_at = now() WHERE id = $1', [profile]);
    expect(await fanout()).toEqual({ enqueued: 1, skippedInactive: 0, skippedBudget: 0 });
    expect(await fanout()).toEqual({ enqueued: 0, skippedInactive: 0, skippedBudget: 0 });
    const hour = (
      await q<{ h: string }>("SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24') AS h")
    )[0]?.h;
    const out = await rows(profile);
    expect(out).toHaveLength(1);
    expect(out[0]?.idempotency_key).toMatch(new RegExp(`^match_profile:${profile}:edit:\\d{10}$`));
    // The bucket is the database's hour (a worker passes none); allow the test to straddle one.
    expect((out[0]?.idempotency_key ?? '').slice(-10) <= (hour ?? '')).toBe(true);
    expect(out[0]).toMatchObject({
      user_id: user,
      topic: 'workflow.match_profile',
      payload: { userId: user, profileId: profile },
    });
    expect(await enqueuedAt(profile)).not.toBeNull();
  });

  it('an edit after this hour’s run waits for the next bucket and is not stamped', async () => {
    const { profile } = await seed({ requested: 'now()' });
    expect((await fanout()).enqueued).toBe(1);
    // The run finished, then the user edited again in the same hour.
    await q(
      `UPDATE profiles SET last_matched_at = now() + interval '1 second',
                           match_requested_at = now() + interval '2 seconds' WHERE id = $1`,
      [profile],
    );
    const stamped = await enqueuedAt(profile);
    expect(await fanout()).toEqual({ enqueued: 0, skippedInactive: 0, skippedBudget: 0 });
    expect(await rows(profile)).toHaveLength(1);
    // Not stamped, so it is still due and the next hour's key enqueues it.
    expect(await enqueuedAt(profile)).toEqual(stamped);
    await q("DELETE FROM outbox WHERE topic = 'workflow.match_profile'"); // as if the hour moved on
    expect((await fanout()).enqueued).toBe(1);
  });

  it('a newly enriched job on a profile title enqueues a cycle run (AC 2)', async () => {
    const { profile } = await seed({ matched: "now() - interval '1 hour'" });
    await job("now() - interval '2 hours'"); // seen by the last run
    await job('now()', { closed: true });
    await job('now()', { status: 'pending' });
    expect((await fanout()).enqueued).toBe(0);
    await job('now()');
    expect((await fanout()).enqueued).toBe(1);
    expect((await rows(profile))[0]?.idempotency_key).toMatch(/:cycle:\d{10}$/);
    expect((await fanout()).enqueued).toBe(0); // pending now
  });

  it('an edit waiting for the next bucket does not hold back this hour’s cycle for a new job (T-728)', async () => {
    const { profile } = await seed({ requested: 'now()' });
    expect((await fanout()).enqueued).toBe(1); // this hour's edit run
    // Earlier in this hour: that run was enqueued and finished, then the user edited again
    // (confirming imported facts). Times are in the past so the order is real.
    await q(
      `UPDATE profiles SET match_enqueued_at = now() - interval '10 minutes',
                           last_matched_at = now() - interval '9 minutes',
                           match_requested_at = now() - interval '8 minutes' WHERE id = $1`,
      [profile],
    );
    expect((await fanout()).enqueued).toBe(0); // the edit waits, as designed
    // A new job is enriched on the profile's title: the cycle allowance for this hour is unused.
    await job("now() - interval '7 minutes'");
    expect(await fanout()).toEqual({ enqueued: 1, skippedInactive: 0, skippedBudget: 0 });
    const keys = (await rows(profile)).map((r) => r.idempotency_key);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toMatch(new RegExp(`^match_profile:${profile}:cycle:\\d{10}$`));
    expect((await fanout()).enqueued).toBe(0); // and the cycle is now pending
    // The cycle run records its start as last_matched_at (match-repo, T-705 D8), which is after
    // the waiting edit's request, so the edit counts as served: the next hour runs nothing.
    await q('UPDATE profiles SET last_matched_at = match_enqueued_at WHERE id = $1', [profile]);
    const served = await q<{ ok: boolean }>(
      'SELECT last_matched_at >= match_requested_at AS ok FROM profiles WHERE id = $1',
      [profile],
    );
    expect(served[0]?.ok).toBe(true);
    await q("DELETE FROM outbox WHERE topic = 'workflow.match_profile'"); // as if the hour moved on
    expect((await fanout()).enqueued).toBe(0);
  });

  it('a lost run stops counting as pending after 2 hours (watchdog condition 1)', async () => {
    const recent = await seed({
      requested: "now() - interval '90 minutes'",
      enqueued: "now() - interval '89 minutes'",
    });
    const lost = await seed({
      requested: "now() - interval '3 hours'",
      enqueued: "now() - interval '179 minutes'",
    });
    const counts = await fanout();
    expect(counts.enqueued).toBe(1);
    expect(await rows(recent.profile)).toHaveLength(0);
    expect(await rows(lost.profile)).toHaveLength(1);
    // A cycle is held back the same way while a run is pending.
    await job('now()');
    expect((await fanout()).enqueued).toBe(0);
  });

  it('skips archived profiles, inactive users and users over the budget, and counts them (AC 4)', async () => {
    await seed({ requested: 'now()', active: null });
    await seed({ requested: 'now()', active: "now() - interval '31 days'" });
    await seed({ requested: 'now()', status: 'disabled' });
    const over = await seed({ requested: 'now()' });
    const archived = await seed({ requested: 'now()' });
    await q('UPDATE profiles SET archived_at = now() WHERE id = $1', [archived.profile]);
    await q(
      `INSERT INTO llm_spend_days (user_id, day, background_micros)
       VALUES ($1, (now() AT TIME ZONE 'UTC')::date, $2)`,
      [over.user, LIMIT],
    );
    const ok = await seed({ requested: 'now()', active: "now() - interval '29 days'" });
    expect(await fanout()).toEqual({ enqueued: 1, skippedInactive: 3, skippedBudget: 1 });
    expect(await rows(ok.profile)).toHaveLength(1);
  });

  it('takes the stalest profiles first, at most a batch per call', async () => {
    const fresh = await seed({ requested: 'now()', matched: "now() - interval '1 minute'" });
    const never = await seed({ requested: 'now()' });
    const old = await seed({ requested: 'now()', matched: "now() - interval '5 days'" });
    expect((await fanout(2)).enqueued).toBe(2);
    expect(await rows(never.profile)).toHaveLength(1);
    expect(await rows(old.profile)).toHaveLength(1);
    expect(await rows(fresh.profile)).toHaveLength(0);
    expect((await fanout(2)).enqueued).toBe(1);
  });

  it('answers only scope match_fanout with no user, and checks its arguments', async () => {
    await seed({ requested: 'now()' });
    await expect(fanout(500, 'job_closure')).rejects.toThrow(/match_fanout/);
    // Both functions: v1 stays for processes from before the T-980 deploy.
    for (const fn of ['app_match_fanout', 'app_match_fanout_v2']) {
      await asRole(tdb.pool, 'autopilot_app', randomUUID(), async (c) => {
        expect(await sqlState(c, `SELECT * FROM ${fn}(500, 30, 1000000)`)).toBe('42501');
      });
      await asRole(tdb.pool, 'autopilot_worker', randomUUID(), async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'match_fanout', true)");
        expect(await sqlState(c, `SELECT * FROM ${fn}(500, 30, 1000000)`)).toBe('42501');
      });
      await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'match_fanout', true)");
        for (const args of ['0, 30, 1', '1001, 30, 1', '10, 0, 1', '10, 366, 1', '10, 30, 0'])
          expect(await sqlState(c, `SELECT * FROM ${fn}(${args})`), `${fn} ${args}`).toBe('23514');
        // The result is three counts: no user id, profile id or row.
        const res = await c.query(`SELECT * FROM ${fn}(10, 30, 1000000)`);
        expect(res.fields.map((f) => f.name)).toEqual([
          'enqueued',
          'skipped_inactive',
          'skipped_budget',
        ]);
        // The gates are closed again after the call.
        const gates = await c.query<{ f: string; b: string }>(
          "SELECT current_setting('app.match_fanout', true) AS f, current_setting('app.llm_budget', true) AS b",
        );
        expect([gates.rows[0]?.f ?? '', gates.rows[0]?.b ?? '']).toEqual(['', '']);
        // The worker role still cannot read other users' profiles or outbox rows itself.
        expect((await c.query('SELECT id FROM profiles')).rowCount).toBe(0);
        expect(
          (await c.query("SELECT id FROM outbox WHERE topic = 'workflow.match_profile'")).rowCount,
        ).toBe(0);
      });
    }
  });
});
