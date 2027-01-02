/** T-507 pipeline on real Postgres: facts per submitted application, recommendations, isolation. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { loadOutcomeFacts, refreshInsights, refreshOutcomeFacts } from './insights.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-507 outcome analytics', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const b = randomUUID();
  let jobId = '';

  const app = async (user: string, state: string, score: number | null, cover = false) => {
    const id = await seedApplication(tdb.pool, { userId: user, state, submittedAt: new Date() });
    let matchId: string | null = null;
    if (score !== null) {
      matchId = (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO matches (user_id, job_id, score, policy_version, status) VALUES ($1, $2, $3, 'p1', 'scored') RETURNING id",
          [user, jobId, score],
        )
      ).rows[0]?.id as string;
    }
    await tdb.pool.query('UPDATE applications SET job_id = $2, match_id = $3 WHERE id = $1', [
      id,
      jobId,
      matchId,
    ]);
    if (cover) {
      await tdb.pool.query(
        "INSERT INTO artifacts (user_id, application_id, kind, content_sha256) VALUES ($1,$2,'cover_letter',$3)",
        [user, id, 'f'.repeat(64)],
      );
    }
    return id;
  };
  const facts = (u: string) => withUserTx(db, u, (tx) => loadOutcomeFacts(tx, u));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${n}${id.slice(0, 4)}`,
        `${n}@example.test`,
      ]);
    }
    const src = (
      await tdb.pool.query<{ id: string }>(
        'INSERT INTO job_sources (key, name, terms_flags) VALUES ($1,$2,$3) RETURNING id',
        ['greenhouse', 'Greenhouse', JSON.stringify(TEST_TERMS_FLAGS)],
      )
    ).rows[0]?.id;
    jobId = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO jobs (source_id, title, terms_flags, posted_at) VALUES ($1,'Engineer',$2, now() - interval '2 days') RETURNING id",
        [src, JSON.stringify(TEST_TERMS_FLAGS)],
      )
    ).rows[0]?.id as string;
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('builds one fact per submitted application and none for the rest', async () => {
    await app(a, 'submitted', 85);
    await app(a, 'interviewing', 72, true);
    await app(a, 'rejected', 55);
    await app(a, 'ghosted', null);
    await app(a, 'queued', 90);
    await app(a, 'withdrawn', 90);
    await app(b, 'interviewing', 90);
    expect(await withUserTx(db, a, (tx) => refreshOutcomeFacts(tx, a))).toBe(4);
    const mine = await facts(a);
    expect(mine).toHaveLength(4);
    const by = (r: string) => mine.filter((f) => f.response === r);
    expect(by('pending')[0]).toMatchObject({
      fitBand: '80+',
      source: 'greenhouse',
      postingAgeDays: 2,
      coverLetter: false,
    });
    expect(by('positive')[0]).toMatchObject({ fitBand: '70-80', coverLetter: true });
    expect(by('rejected')[0]?.fitBand).toBe('<60');
    expect(by('none')[0]?.fitBand).toBe('unknown');
    const stage = await tdb.pool.query<{ stage_reached: string | null }>(
      "SELECT stage_reached FROM outcome_facts WHERE user_id = $1 AND response = 'pending'",
      [a],
    );
    expect(stage.rows[0]?.stage_reached).toBe('submitted');
  });

  it('T-982: an application whose form has no place for a letter counts neither way', async () => {
    const u = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      u,
      `w_nop${u.slice(0, 4)}`,
      'nop@example.test',
    ]);
    const form = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO form_schemas (ats, signature, schema, source, version) VALUES ('lever', 'nop', $1::jsonb, 'api', 1) RETURNING id",
        [JSON.stringify({ version: 1, ats: 'lever', source: 'api', fields: [] })],
      )
    ).rows[0]?.id as string;
    const job = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO jobs (title, terms_flags, content_hash, form_schema_id) VALUES ('No letter', $1::jsonb, 'nop1', $2) RETURNING id",
        [JSON.stringify(TEST_TERMS_FLAGS), form],
      )
    ).rows[0]?.id as string;
    const id = await seedApplication(tdb.pool, {
      userId: u,
      state: 'interviewing',
      submittedAt: new Date(),
    });
    await tdb.pool.query('UPDATE applications SET job_id = $2 WHERE id = $1', [id, job]);
    await withUserTx(db, u, (tx) => refreshOutcomeFacts(tx, u));
    expect((await facts(u))[0]?.coverLetter).toBe(false);
    await withUserTx(db, u, (tx) =>
      refreshOutcomeFacts(tx, u, { formHasNoCoverPlace: () => true }),
    );
    expect((await facts(u))[0]?.coverLetter).toBeNull();
  });

  it('is repeatable and isolated per user', async () => {
    await withUserTx(db, a, (tx) => refreshOutcomeFacts(tx, a));
    expect(await facts(a)).toHaveLength(4);
    expect(await facts(b)).toHaveLength(0);
    expect(await withUserTx(db, b, (tx) => refreshOutcomeFacts(tx, b))).toBe(1);
    expect(await facts(a)).toHaveLength(4);
    // RLS: user a sees none of b's rows even without the user filter.
    const seen = await withUserTx(
      db,
      a,
      async (tx) =>
        (await tx.execute<{ n: number }>('select count(*)::int as n from outcome_facts')).rows[0]
          ?.n,
    );
    expect(seen).toBe(4);
  });

  it('recommends only with enough data, keeps dismissed advice, and stores a valid narrative', async () => {
    const quiet = await withUserTx(db, a, (tx) => refreshInsights(tx, a));
    expect(quiet.stats.recommendations).toEqual([]);
    expect(quiet.narrative).toContain('No recommendation yet');

    for (let i = 0; i < 25; i += 1) await app(a, i < 12 ? 'interviewing' : 'ghosted', 88);
    for (let i = 0; i < 25; i += 1) await app(a, i < 1 ? 'interviewing' : 'ghosted', 50);
    const out = await withUserTx(db, a, (tx) => refreshInsights(tx, a));
    expect(out.stats.recommendations.map((r) => r.ruleKey)).toContain('raise_fit_threshold');
    const rows = await tdb.pool.query<{ rule_key: string; status: string; narrative: string }>(
      'SELECT rule_key, status, narrative FROM recommendations WHERE user_id=$1',
      [a],
    );
    expect(rows.rows.map((r) => r.rule_key)).toContain('raise_fit_threshold');
    expect(rows.rows[0]?.status).toBe('new');
    expect(rows.rows[0]?.narrative).toContain('minimum fit');

    // Dismissed advice is not re-created; re-running does not duplicate it.
    await tdb.pool.query(
      "UPDATE recommendations SET status='dismissed' WHERE user_id=$1 AND rule_key='raise_fit_threshold'",
      [a],
    );
    await withUserTx(db, a, (tx) => refreshInsights(tx, a));
    const after = await tdb.pool.query(
      "SELECT status FROM recommendations WHERE user_id=$1 AND rule_key='raise_fit_threshold'",
      [a],
    );
    expect(after.rows).toEqual([{ status: 'dismissed' }]);
  });
});
