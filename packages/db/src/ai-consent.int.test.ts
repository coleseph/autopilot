/**
 * T-924, real Postgres: the answer is stored on the users row under the existing RLS, both the app
 * and the worker login can read the caller's own answer and nobody else's, the check keeps the three
 * columns together, withdrawal deletes the profile embeddings, and the open user transaction is
 * handed only to a reader for the same user.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NO_AI_CONSENT,
  aiConsentAllows,
  readAiConsent,
  withdrawAiConsent,
  writeAiConsent,
} from './ai-consent.js';
import type { DataAccessHandle } from './access.js';
import { currentUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe('aiConsentAllows', () => {
  const at = new Date();
  it('allows only a grant at the current version or later', () => {
    expect(aiConsentAllows(NO_AI_CONSENT, 1)).toBe(false);
    expect(aiConsentAllows({ answer: 'declined', version: 1, at }, 1)).toBe(false);
    expect(aiConsentAllows({ answer: 'granted', version: 1, at }, 2)).toBe(false);
    expect(aiConsentAllows({ answer: 'granted', version: 2, at }, 2)).toBe(true);
    expect(aiConsentAllows({ answer: 'granted', version: 3, at }, 2)).toBe(true);
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-924 AI consent storage', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let worker: DataAccessHandle;
  const a = randomUUID();
  const b = randomUUID();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    for (const [i, id] of [a, b].entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos-${String(i)}-${id}`,
        `u${String(i)}-${id}@example.test`,
      ]);
    }
  });
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('reads as never asked until an answer is recorded', async () => {
    expect(await app.withUserTx(a, (tx) => readAiConsent(tx, a))).toEqual(NO_AI_CONSENT);
  });

  it('records an answer that the app and the worker login both read, for their own user only', async () => {
    const at = new Date('2026-12-24T06:00:00Z');
    expect(await app.withUserTx(a, (tx) => writeAiConsent(tx, a, 'granted', 1, at))).toBe(true);
    const viaApp = await app.withUserTx(a, (tx) => readAiConsent(tx, a));
    const viaWorker = await worker.withUserTx(a, (tx) => readAiConsent(tx, a));
    expect(viaApp).toEqual({ answer: 'granted', version: 1, at });
    expect(viaWorker).toEqual(viaApp);
    // RLS: user b neither reads a's answer nor writes it.
    expect(await app.withUserTx(b, (tx) => readAiConsent(tx, a))).toEqual(NO_AI_CONSENT);
    expect(await app.withUserTx(b, (tx) => writeAiConsent(tx, a, 'declined', 1))).toBe(false);
    expect((await app.withUserTx(a, (tx) => readAiConsent(tx, a))).answer).toBe('granted');
  });

  it('keeps the three columns together (database check)', async () => {
    const bad = [
      "UPDATE users SET ai_consent = 'granted' WHERE id = $1",
      "UPDATE users SET ai_consent = 'maybe', ai_consent_version = 1, ai_consent_at = now() WHERE id = $1",
      "UPDATE users SET ai_consent = 'granted', ai_consent_version = 0, ai_consent_at = now() WHERE id = $1",
      'UPDATE users SET ai_consent_version = 1 WHERE id = $1',
    ];
    const client = await tdb.pool.connect();
    try {
      await client.query('BEGIN');
      for (const text of bad) expect(await sqlState(client, text, [b]), text).toBe('23514');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('withdrawal declines at the version and deletes the profile embeddings', async () => {
    const vec = `[${Array.from({ length: 1024 }, () => '0.1').join(',')}]`;
    for (const t of ['one', 'two']) {
      await tdb.pool.query(
        'INSERT INTO experience_facts (user_id, text, embedding) VALUES ($1, $2, $3::vector)',
        [a, t, vec],
      );
    }
    await tdb.pool.query(
      'INSERT INTO experience_facts (user_id, text, embedding) VALUES ($1, $2, $3::vector)',
      [b, 'other', vec],
    );
    const out = await app.withUserTx(a, (tx) => withdrawAiConsent(tx, a, 1));
    expect(out).toEqual({ written: true, embeddingsDeleted: 2 });
    const after = await app.withUserTx(a, (tx) => readAiConsent(tx, a));
    expect(after.answer).toBe('declined');
    const left = await tdb.pool.query<{ user_id: string; n: string }>(
      'SELECT user_id, count(*) AS n FROM experience_facts WHERE embedding IS NOT NULL GROUP BY user_id',
    );
    expect(left.rows).toEqual([{ user_id: b, n: '1' }]);
  });

  it("withdrawal also deletes the person's open experience note, and only theirs (T-741 D2)", async () => {
    for (const u of [a, b])
      await tdb.pool.query(
        "INSERT INTO experience_notes (user_id, label, enc_text, wrapped_key) VALUES ($1, 'club', '\\x01', '\\x02')",
        [u],
      );
    await app.withUserTx(a, (tx) => writeAiConsent(tx, a, 'granted', 1));
    await app.withUserTx(a, (tx) => withdrawAiConsent(tx, a, 1));
    const left = await tdb.pool.query<{ user_id: string }>('SELECT user_id FROM experience_notes');
    expect(left.rows).toEqual([{ user_id: b }]);
  });

  it('hands out the open transaction only for the same user', async () => {
    expect(currentUserTx(a)).toBeUndefined();
    await app.withUserTx(a, (tx) => {
      expect(currentUserTx(a)).toBe(tx);
      expect(currentUserTx(b)).toBeUndefined();
      return Promise.resolve();
    });
    expect(currentUserTx(a)).toBeUndefined();
    await worker.withSystemTx(
      { scope: 'job_scheduler', reason: 'test', trace: testTraceOrigin() },
      () => {
        expect(currentUserTx(a)).toBeUndefined();
        return Promise.resolve();
      },
    );
  });
});
