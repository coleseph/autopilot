/** Intent catalog and observations (T-205): versioned catalog, user-scoped observations, review queue. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  appendIntentExemplar,
  insertIntentVersion,
  insertQuestionObservation,
  latestIntents,
  listExemplarCandidates,
  type IntentVersionRow,
} from './intents.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const sys = { scope: 'intent_catalog', reason: 'policy', trace: testTraceOrigin() } as const;
const WHY: IntentVersionRow = {
  key: 'why_this_role',
  version: 1,
  label: 'Why this company or role',
  riskClass: 'standard',
  sensitivity: 'S1',
  answerType: 'long_text',
  inheritanceRule: 'profile_overridable',
  exemplars: ['why do you want to work here'],
  lexicon: [{ pattern: '\\bwhy us\\b', kind: 'phrase' }],
};

describe.skipIf(DATABASE_URL === undefined)('intent catalog repository', () => {
  let tdb: TestDatabase;
  let db: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  const users = Array.from({ length: 6 }, () => randomUUID());
  const fresh = randomUUID();
  let whyId = '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
    for (const [i, id] of [...users, fresh].entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${i}`,
        `${i}@x.test`,
      ]);
    }
  });

  afterAll(async () => {
    await tdb.drop();
  });

  it('inserts a version once and lists the latest', async () => {
    expect(await withSystemTx(wdb, sys, (tx) => insertIntentVersion(tx, WHY))).toBe(true);
    expect(await withSystemTx(wdb, sys, (tx) => insertIntentVersion(tx, WHY))).toBe(false);
    const latest = await withSystemTx(wdb, sys, (tx) => latestIntents(tx));
    expect(latest).toHaveLength(1);
    whyId = latest[0]?.id ?? '';
    expect(latest[0]).toMatchObject({ key: 'why_this_role', version: 1 });
  });

  it('the app role can read the catalog but not write it', async () => {
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE autopilot_app');
      const { rows } = await c.query('SELECT key FROM question_intents');
      expect(rows).toHaveLength(1);
      await expect(
        c.query("INSERT INTO question_intents (key, label, version) VALUES ('x', 'x', 1)"),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('observations are written in the user transaction and invisible to other users', async () => {
    const old = new Date(Date.now() - 30 * 86_400_000);
    for (const u of users) {
      await withUserTx(db, u, async (tx) => {
        for (let i = 0; i < 10; i += 1) {
          await insertQuestionObservation(tx, {
            userId: u,
            applicationId: null,
            ats: 'greenhouse',
            rawText: 'What made you apply?',
            normalizedText: i === 0 ? 'what made you apply' : `filler ${i} ${u.slice(0, 8)}`,
            intentId: whyId,
            confidence: null,
            method: 'user',
          });
        }
      });
      await tdb.pool.query('UPDATE question_observations SET created_at = $2 WHERE user_id = $1', [
        u,
        old,
      ]);
    }
    await withUserTx(db, fresh, (tx) =>
      insertQuestionObservation(tx, {
        userId: fresh,
        applicationId: null,
        ats: 'lever',
        rawText: 'What made you apply?',
        normalizedText: 'what made you apply',
        intentId: whyId,
        confidence: null,
        method: 'user',
      }),
    );
    const seen = await withUserTx(db, fresh, (tx) =>
      tx.execute('SELECT count(*)::int AS n FROM question_observations'),
    );
    expect(seen.rows[0]).toEqual({ n: 1 });
  });

  it('the review queue counts only established accounts, and only in the intent_catalog scope', async () => {
    const q = {
      establishedBefore: new Date(Date.now() - 14 * 86_400_000),
      minObservations: 10,
      minAccounts: 2,
      limit: 10,
    };
    const rows = await withSystemTx(wdb, sys, (tx) => listExemplarCandidates(tx, q));
    const top = rows.find((r) => r.normalizedText === 'what made you apply');
    expect(top).toEqual({
      intentId: whyId,
      normalizedText: 'what made you apply',
      establishedAccounts: 6,
    });
    // One-off texts (a single account) are never surfaced, even with a floor of 1 requested.
    const all = await withSystemTx(wdb, sys, (tx) =>
      listExemplarCandidates(tx, { ...q, minAccounts: 1, limit: 100 }),
    );
    expect(all.every((r) => r.establishedAccounts >= 2)).toBe(true);
    expect(all.some((r) => r.normalizedText.startsWith('filler'))).toBe(false);
    // Outside the scope the function refuses.
    const refused = await withSystemTx(
      wdb,
      { scope: 'outbox_drain', reason: 'policy', trace: testTraceOrigin() },
      (tx) => listExemplarCandidates(tx, q),
    ).catch((e: unknown) => (e as { cause?: { message?: string } }).cause?.message ?? String(e));
    expect(refused).toMatch(/intent_catalog scope/);
  });

  it("the intent_catalog scope cannot read other users' observation rows (user_id, application_id)", async () => {
    const rows = await withSystemTx(wdb, sys, (tx) =>
      tx.execute('SELECT user_id, application_id FROM question_observations'),
    );
    expect(rows.rows).toEqual([]);
  });

  it('only the worker role may call the candidates function', async () => {
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE autopilot_app');
      await expect(
        c.query('SELECT * FROM app_intent_exemplar_candidates(now(), 1, 2, 10)'),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('appending an exemplar writes the next version with the lexicon copied', async () => {
    const v = await withSystemTx(wdb, sys, (tx) =>
      appendIntentExemplar(tx, 'why_this_role', 'what made you apply'),
    );
    expect(v).toBe(2);
    const again = await withSystemTx(wdb, sys, (tx) =>
      appendIntentExemplar(tx, 'why_this_role', 'what made you apply'),
    );
    expect(again).toBeNull();
    const latest = await withSystemTx(wdb, sys, (tx) => latestIntents(tx));
    expect(latest[0]).toMatchObject({
      version: 2,
      exemplars: ['why do you want to work here', 'what made you apply'],
    });
    const { rows } = await tdb.pool.query(
      'SELECT l.version, l.pattern FROM intent_lexicon l JOIN question_intents q ON q.id = l.intent_id WHERE q.version = 2',
    );
    expect(rows).toEqual([{ version: 2, pattern: '\\bwhy us\\b' }]);
    expect(await withSystemTx(wdb, sys, (tx) => appendIntentExemplar(tx, 'nope', 'x'))).toBeNull();
  });
});
