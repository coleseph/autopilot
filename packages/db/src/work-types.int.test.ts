/**
 * T-830 part 4 on real Postgres: a job's employment type reaches scoring only when the posting states
 * it (source `ats`); a type read from the title is never passed on, so it cannot leave a job out. And
 * a person's chosen work types are read from the profile, ignoring words the list does not know.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { loadJobFacts } from './match-repo.js';
import { loadSeekerFacts } from './seeker-facts.js';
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

describe.skipIf(DATABASE_URL === undefined)('work types reach matching (T-830 part 4)', () => {
  let tdb: TestDatabase;
  let db: Database;
  let user = '';
  let profile = '';
  const q = async <T extends object = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ) => (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(
      db,
      { scope: 'workflow_step', userId: user, reason: 'test', trace: testTraceOrigin() },
      fn,
    );
  const job = async (type: string | null, source: string | null) =>
    (
      await q<{ id: string }>(
        `INSERT INTO jobs (title, terms_flags, content_hash, enrich_status, employment_type, employment_type_source)
         VALUES ('Engineer', $1::jsonb, 'h', 'done', $2, $3) RETURNING id`,
        [TERMS, type, source],
      )
    )[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    user =
      (
        await q<{ id: string }>(
          "INSERT INTO users (workos_user_id, email) VALUES ('w_wt', 'wt@x.test') RETURNING id",
        )
      )[0]?.id ?? '';
    profile =
      (
        await q<{ id: string }>(
          "INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id",
          [user],
        )
      )[0]?.id ?? '';
    await q(
      'INSERT INTO profile_preferences (user_id, profile_id, work_types) VALUES ($1, $2, $3)',
      [user, profile, ['contract', 'unknown-word']],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-830 AC 5: a type the posting states is passed on, a type read from the title is not, and none stays none', async () => {
    const stated = await job('full_time', 'ats');
    const guessed = await job('internship', 'title');
    const silent = await job(null, null);
    const facts = await sys((tx) => loadJobFacts(tx, [stated, guessed, silent]));
    const by = new Map(facts.map((f) => [f.jobId, f.employmentType]));
    expect(by.get(stated)).toBe('full_time');
    expect(by.get(guessed)).toBeNull();
    expect(by.get(silent)).toBeNull();
  });

  it('T-830 AC 5: the person chosen types come from the profile, and only known ones', async () => {
    const seeker = await sys((tx) => loadSeekerFacts(tx, user, profile, new Date()));
    expect(seeker?.facts.workTypes).toEqual(['contract']);
  });
});
