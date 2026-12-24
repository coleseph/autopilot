/** Seeding the taxonomy into the catalog, and the consensus promotion run (T-205, AB-16). */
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
import { TAXONOMY } from './taxonomy/index.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const caller = { trace: testTraceOrigin() };

describe.skipIf(DATABASE_URL === undefined)('intent catalog seed and promotion', () => {
  let tdb: TestDatabase;
  let access: DataAccess;
  const users = Array.from({ length: 5 }, () => randomUUID());

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    access = await loginDataAccess(tdb, 'worker', { max: 2 });
    for (const [i, id] of users.entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${i}`,
        `${i}@x.test`,
      ]);
    }
  });

  afterAll(async () => {
    await access.close();
    await tdb.drop();
  });

  it('seeds every intent once; a second run inserts nothing', async () => {
    expect(await seedIntentCatalog(access, caller)).toBe(TAXONOMY.length);
    expect(await seedIntentCatalog(access, caller)).toBe(0);
    const { rows } = await tdb.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM intent_lexicon WHERE kind = 'phrase'",
    );
    expect(rows[0]?.n).toBe(TAXONOMY.reduce((n, d) => n + d.lexicon.phrases.length, 0));
    const audit = await tdb.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'system_scope.use' AND target_id = 'intent_catalog'",
    );
    expect(audit.rows[0]?.n).toBe(2);
  });

  it('promotes a standard text five established accounts agree on, and never a risky one', async () => {
    const latest = await access.withSystemTx(
      { scope: 'intent_catalog', reason: 'policy', trace: testTraceOrigin() },
      (tx) => latestIntents(tx),
    );
    const idOf = new Map(latest.map((l) => [l.key, l.id]));
    const keyById = new Map(latest.map((l) => [l.id, l.key]));
    const old = new Date(Date.now() - 30 * 86_400_000);
    for (const u of users) {
      await access.withUserTx(u, async (tx) => {
        const obs = (text: string, key: string) =>
          insertQuestionObservation(tx, {
            userId: u,
            applicationId: null,
            ats: 'ashby',
            rawText: text,
            normalizedText: text,
            intentId: idOf.get(key) ?? null,
            confidence: null,
            method: 'user',
          });
        await obs('what made you apply to the company', 'why_this_role');
        await obs('tell us how you identify', 'eeo_race');
        for (let i = 0; i < 8; i += 1) await obs(`padding ${i}`, 'additional_information');
      });
      await tdb.pool.query('UPDATE question_observations SET created_at = $2 WHERE user_id = $1', [
        u,
        old,
      ]);
    }
    const out = await runConsensusPromotion(access, {
      ...caller,
      now: new Date(),
      intentKeyById: keyById,
    });
    const why = out.find((o) => o.text === 'what made you apply to the company');
    expect(why).toMatchObject({
      intent: 'why_this_role',
      decision: { promote: true, via: 'consensus' },
      newVersion: 2,
    });
    const race = out.find((o) => o.intent === 'eeo_race');
    expect(race).toMatchObject({
      decision: { promote: false, reason: 'risky_needs_review' },
      newVersion: null,
    });
    const { rows } = await tdb.pool.query<{ v: number }>(
      "SELECT max(version) AS v FROM question_intents WHERE key = 'eeo_race'",
    );
    expect(rows[0]?.v).toBe(1);
  });
});
