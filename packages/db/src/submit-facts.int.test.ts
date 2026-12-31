/**
 * T-956 part 4 on real Postgres: the send facts read the eligibility flag from the reasons stored
 * on the match, whichever lane policy version placed it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { loadSubmitFacts } from './submit-facts.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('send facts from a stored match (T-956)', () => {
  let tdb: TestDatabase;
  let db: Database;
  const user = randomUUID();
  let profile = '';

  const one = async (text: string, values: unknown[] = []): Promise<string> => {
    const id = (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id;
    if (id === undefined) throw new Error('no row');
    return id;
  };
  /** An application whose match carries these reason codes. */
  const withReasons = async (policy: string, reasons: readonly string[]): Promise<string> => {
    const job = await one(
      "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Engineer', $1::jsonb, $2) RETURNING id",
      [JSON.stringify(TEST_TERMS_FLAGS), randomUUID()],
    );
    const match = await one(
      "INSERT INTO matches (user_id, profile_id, job_id, score, lane, lane_reasons, policy_version, status) VALUES ($1, $2, $3, 80, 'one_tap', $4::text[], $5, 'scored') RETURNING id",
      [user, profile, job, reasons, policy],
    );
    return one(
      "INSERT INTO applications (user_id, profile_id, job_id, match_id, state, lane, ats) VALUES ($1, $2, $3, $4, 'matched', 'one_tap', 'greenhouse') RETURNING id",
      [user, profile, job, match],
    );
  };
  const unknowns = async (applicationId: string) =>
    (await withUserTx(db, user, (tx) => loadSubmitFacts(tx, user, applicationId)))
      ?.knockoutUnknowns;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_sf', 'sf@x.test')",
      [user],
    );
    profile = await one("INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id", [
      user,
    ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('an unanswered eligibility question counts under lane-v1 and lane-v2 codes alike', async () => {
    expect(await unknowns(await withReasons('lane-v1', ['knockout_unanswered']))).toBe(1);
    expect(await unknowns(await withReasons('lane-v2', ['knockout', 'review_chosen']))).toBe(1);
    expect(await unknowns(await withReasons('lane-v2', ['review_chosen']))).toBe(0);
    expect(await unknowns(await withReasons('lane-v2', []))).toBe(0);
  });
});
