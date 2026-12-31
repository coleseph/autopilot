/**
 * T-979 on real Postgres: the stored rerank answer (key, tries, time) and the order in which a
 * job's requirements are read, since the key hashes what the model is shown.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { loadJobFacts } from './match-repo.js';
import { clearReranks, loadStoredReranks, saveRerank } from './match-rerank.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';

const TERMS = JSON.stringify({
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
});

describe.skipIf(DATABASE_URL === undefined)('T-979 stored rerank answers', () => {
  let tdb: TestDatabase;
  let db: Database;
  let user = '';
  let profile = '';
  let jobId = '';
  const q = async <T extends object = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ) => (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;
  const one = async (text: string, values: unknown[] = []): Promise<string> => {
    const id = (await q<{ id: string }>(text, values))[0]?.id;
    if (id === undefined) throw new Error('no row');
    return id;
  };
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(
      db,
      { scope: 'workflow_step', userId: user, reason: 'test', trace: testTraceOrigin() },
      fn,
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    const fam = await one(
      "INSERT INTO title_families (name, track) VALUES ('F', 'tech') RETURNING id",
    );
    const title = await one(
      "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('Eng', 'eng', $1) RETURNING id",
      [fam],
    );
    user = await one(
      "INSERT INTO users (workos_user_id, email) VALUES ('w_rr', 'rr@x.test') RETURNING id",
    );
    profile = await one("INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id", [
      user,
    ]);
    jobId = await one(
      `INSERT INTO jobs (title, title_id, terms_flags, content_hash, enrich_status)
       VALUES ('Engineer', $1, $2::jsonb, 'h', 'done') RETURNING id`,
      [title, TERMS],
    );
    await q(
      `INSERT INTO matches (user_id, profile_id, job_id, policy_version, status, score, components)
       VALUES ($1, $2, $3, 'p1', 'scored', 50, '{"rerank": {"value": null, "note": "not reranked"}}')`,
      [user, profile, jobId],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-979 AC 3: requirements come back in one order whatever the insert order was', async () => {
    for (const [kind, text] of [
      ['skill', 'Zig'],
      ['skill', 'Python'],
      ['skill', 'Go'],
      ['education', 'BSc'],
    ] as const)
      await q(
        `INSERT INTO job_requirements (job_id, kind, text, route, required)
         VALUES ($1, $2, $3, 'test', true)`,
        [jobId, kind, text],
      );
    const facts = await sys((tx) => loadJobFacts(tx, [jobId]));
    expect(facts[0]?.requirements.map((r) => r.text)).toEqual(['BSc', 'Go', 'Python', 'Zig']);
  });

  it('T-979 AC 3: tries count up on the same key, restart on a new one, and an answer resets them', async () => {
    const tries = async () =>
      (await q<{ t: number | null }>('SELECT rerank_tries AS t FROM matches'))[0]?.t;
    const save = (key: string, answered: boolean) =>
      sys((tx) => saveRerank(tx, user, profile, [{ jobId, key, answered }]));
    await save('k1', false);
    expect(await tries()).toBe(1);
    await save('k1', false);
    await save('k1', false);
    await save('k1', false);
    expect(await tries()).toBe(3);
    await save('k2', false);
    expect(await tries()).toBe(1);
    await save('k2', true);
    expect(await tries()).toBe(0);
    const stored = await sys((tx) => loadStoredReranks(tx, user, profile));
    expect(stored.get(jobId)).toMatchObject({ key: 'k2', tries: 0 });
    expect(await sys((tx) => clearReranks(tx, user))).toBe(1);
    expect((await sys((tx) => loadStoredReranks(tx, user, profile))).size).toBe(0);
  });
});
