/**
 * T-510: evidence for TM-LLM-06 and AB-16. A shared intent mapping changes only when k >= 5
 * distinct established accounts agree. Repeat votes from one account, fresh accounts and thin
 * accounts do not count. This runs the real promotion over the real definer, not the pure policy.
 */
import { randomUUID } from 'node:crypto';
import { insertQuestionObservation, latestIntents, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runConsensusPromotion, seedIntentCatalog } from './catalog.js';
import { ESTABLISHED_MIN_OBSERVATIONS, PROMOTION_K } from './review.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const caller = { trace: testTraceOrigin() };
const TEXT = 'what drew you to this team';
const DAY = 86_400_000;

describe.skipIf(DATABASE_URL === undefined)('T-510 shared mapping promotion threshold', () => {
  let tdb: TestDatabase;
  let access: DataAccess;
  let idOf: Map<string, string>;
  let keyById: Map<string, string>;
  let n = 0;

  /** An account that assigns TEXT to why_this_role `votes` times, padded to `observations` rows. */
  async function account(opts: { ageDays: number; votes: number; observations: number }) {
    const u = randomUUID();
    n += 1;
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      u,
      `w_k_${n}`,
      `k${n}@x.test`,
    ]);
    await access.withUserTx(u, async (tx) => {
      for (let i = 0; i < opts.observations; i += 1)
        await insertQuestionObservation(tx, {
          userId: u,
          applicationId: null,
          ats: 'greenhouse',
          rawText: 'q',
          normalizedText: i < opts.votes ? TEXT : `padding ${n} ${i}`,
          intentId: idOf.get(i < opts.votes ? 'why_this_role' : 'additional_information') ?? null,
          confidence: null,
          method: 'user',
        });
    });
    await tdb.pool.query('UPDATE question_observations SET created_at = $2 WHERE user_id = $1', [
      u,
      new Date(Date.now() - opts.ageDays * DAY),
    ]);
  }

  const run = async () =>
    (
      await runConsensusPromotion(access, { ...caller, now: new Date(), intentKeyById: keyById })
    ).find((o) => o.text === TEXT);

  const version = async () =>
    (
      await tdb.pool.query<{ v: number }>(
        "SELECT max(version)::int AS v FROM question_intents WHERE key = 'why_this_role'",
      )
    ).rows[0]?.v;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    access = await loginDataAccess(tdb, 'worker', { max: 2 });
    await seedIntentCatalog(access, caller);
    const latest = await access.withSystemTx(
      { scope: 'intent_catalog', reason: 'policy', trace: testTraceOrigin() },
      (tx) => latestIntents(tx),
    );
    idOf = new Map(latest.map((l) => [l.key, l.id]));
    keyById = new Map(latest.map((l) => [l.id, l.key]));
  });

  afterAll(async () => {
    await access.close();
    await tdb.drop();
  });

  it('T-510: test for TM-LLM-06 and AB-16 k >= 5 distinct established accounts, and nothing less, change a shared mapping', async () => {
    expect(PROMOTION_K).toBe(5);
    const full = ESTABLISHED_MIN_OBSERVATIONS;
    // k - 1 established accounts, one of them voting 30 times: still one vote each.
    for (let i = 0; i < PROMOTION_K - 1; i += 1)
      await account({ ageDays: 30, votes: i === 0 ? 30 : 1, observations: i === 0 ? 30 : full });
    // Accounts that must not count: too new, and old but too thin to vote.
    for (let i = 0; i < 3; i += 1) await account({ ageDays: 1, votes: 1, observations: full });
    for (let i = 0; i < 3; i += 1) await account({ ageDays: 30, votes: 1, observations: full - 1 });

    const before = await run();
    expect(before).toMatchObject({
      intent: 'why_this_role',
      decision: { promote: false, reason: 'not_enough_accounts' },
      newVersion: null,
    });
    expect(await version()).toBe(1);

    // The k-th distinct established account tips it.
    await account({ ageDays: 30, votes: 1, observations: full });
    const after = await run();
    expect(after).toMatchObject({
      intent: 'why_this_role',
      decision: { promote: true, via: 'consensus' },
      newVersion: 2,
    });
    expect(await version()).toBe(2);
  });
});
