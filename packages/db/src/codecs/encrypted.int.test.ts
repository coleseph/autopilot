/**
 * T-104 integration: S3 answers are ciphertext in Postgres (AC 1), a
 * ciphertext moved to another row does not decrypt (AC 2), deleting a user
 * destroys the DEK so later reads fail (AC 3), all with the local KMS (AC 4).
 */
import { randomUUID } from 'node:crypto';
import {
  DecryptionError,
  KeyUnavailableError,
  LocalKms,
  UserKeyring,
  uuidv7,
  type FieldRef,
} from '@autopilot/crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DataAccess } from '../access.js';
import { createWrappedKeyStore } from '../keys.js';
import { answers } from '../schema/answers.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '../__tests__/db.js';
import { decryptField, encryptField } from './encrypted.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('T-104 field-level encryption in Postgres', () => {
  let tdb: TestDatabase;
  let access: DataAccess;
  let kms: LocalKms;
  let wrappingKeyId: string;
  let ring: UserKeyring;
  const a = randomUUID();
  const intents: Record<string, string> = {};

  const refFor = (rowId: string): FieldRef => ({
    userId: a,
    table: 'answers',
    column: 'enc_value',
    rowId,
  });
  const newRing = () =>
    new UserKeyring({ kms, wrappingKeyId, store: createWrappedKeyStore(access) });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    access = await loginDataAccess(tdb, 'worker', { max: 2 });
    kms = new LocalKms();
    wrappingKeyId = kms.createKey();
    ring = newRing();
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w', 'a@x.test')",
      [a],
    );
    for (const key of ['eeo_race', 'eeo_gender', 'veteran_status', 'disability']) {
      const r = await tdb.pool.query<{ id: string }>(
        "INSERT INTO question_intents (key, version, label, sensitivity) VALUES ($1, 1, $1, 'S3') RETURNING id",
        [key],
      );
      intents[key] = r.rows[0]?.id ?? '';
    }
  });
  afterAll(async () => {
    await access.close();
    await tdb.drop();
  });

  async function saveAnswer(intent: string, value: string): Promise<string> {
    const key = await ring.get(a); // KMS before the transaction
    const rowId = uuidv7();
    await access.withUserTx(a, (tx) =>
      tx.insert(answers).values({
        id: rowId,
        userId: a,
        intentId: intents[intent] ?? '',
        encValue: encryptField(key, refFor(rowId), value),
        source: 'user',
      }),
    );
    return rowId;
  }

  async function readAnswer(rowId: string): Promise<string> {
    const key = await ring.get(a);
    const [row] = await access.withUserTx(a, (tx) =>
      tx
        .select({ enc: answers.encValue })
        .from(answers)
        .where(and(eq(answers.id, rowId), eq(answers.userId, a))),
    );
    if (!row?.enc) throw new Error('no row');
    return decryptField<string>(key, refFor(rowId), row.enc);
  }

  it('provisions a DEK wrapped under the user_id context', async () => {
    await ring.provision(a);
    const r = await tdb.pool.query<{ w: Buffer; v: number }>(
      'SELECT wrapped_dek AS w, dek_version AS v FROM users WHERE id = $1',
      [a],
    );
    expect(r.rows[0]?.w.length).toBeGreaterThan(32);
    expect(r.rows[0]?.v).toBe(1);
    expect(kms.calls.find((c) => c.op === 'generateDataKey')?.context).toEqual({
      user_id: a,
      purpose: 'user_dek',
    });
  });

  it('stores S3 answers as ciphertext and reads them back (AC 1)', async () => {
    const rowId = await saveAnswer('eeo_race', 'Hispanic or Latino');
    const raw = await tdb.pool.query<{ enc: Buffer; value: string | null }>(
      'SELECT enc_value AS enc, value FROM answers WHERE id = $1',
      [rowId],
    );
    const enc = raw.rows[0]?.enc ?? Buffer.alloc(0);
    expect(enc.subarray(0, 4)).toEqual(Buffer.from([0x41, 0x50, 0x01, 0x01]));
    expect(enc.includes(Buffer.from('Hispanic'))).toBe(false);
    expect(raw.rows[0]?.value).toBeNull();
    expect(await readAnswer(rowId)).toBe('Hispanic or Latino');
  });

  it('a ciphertext swapped into another row fails to decrypt (AC 2)', async () => {
    const r1 = await saveAnswer('eeo_gender', 'Woman');
    const r2 = await saveAnswer('veteran_status', 'Not a protected veteran');
    await tdb.pool.query(
      'UPDATE answers SET enc_value = (SELECT enc_value FROM answers WHERE id = $1) WHERE id = $2',
      [r1, r2],
    );
    await expect(readAnswer(r2)).rejects.toBeInstanceOf(DecryptionError);
    expect(await readAnswer(r1)).toBe('Woman');
  });

  it('deleting the user destroys the DEK, and later reads fail even with a copied ciphertext (AC 3)', async () => {
    const rowId = await saveAnswer('disability', 'No');
    const copy = (
      await tdb.pool.query<{ enc: Buffer }>('SELECT enc_value AS enc FROM answers WHERE id = $1', [
        rowId,
      ])
    ).rows[0]?.enc;
    const cachedKey = await ring.get(a);

    // Account deletion (T-210 will orchestrate): shred, then delete the account.
    await ring.shred(a);
    const after = await tdb.pool.query<{ w: Buffer | null }>(
      'SELECT wrapped_dek AS w FROM users WHERE id = $1',
      [a],
    );
    expect(after.rows[0]?.w).toBeNull();
    await access.withSystemTx(
      { scope: 'account_deletion', userId: a, reason: 'user request', trace: testTraceOrigin() },
      (tx) => tx.execute(`DELETE FROM users WHERE id = '${a}'`),
    );

    await expect(ring.get(a)).rejects.toBeInstanceOf(KeyUnavailableError);
    await expect(newRing().get(a)).rejects.toBeInstanceOf(KeyUnavailableError);
    expect(() => cachedKey.decrypt(refFor(rowId), copy ?? new Uint8Array())).toThrow(
      DecryptionError,
    );
  });
});
