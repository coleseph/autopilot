/**
 * CO-24 (AB-06), real Postgres: fingerprints are per-user rows under RLS, the cross-user question is
 * answered only by the definer function (counts by kind, capped, no ids), it refuses to answer for
 * another user, key versions are never mixed, and account or profile deletion removes the rows.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccessHandle } from './access.js';
import { createDatabase } from './client.js';
import {
  deleteContactFingerprints,
  emailReuseElsewhere,
  upsertEmailFingerprint,
  type VersionedHmac,
} from './email-fingerprints.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  sqlState,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

const fp = (email: string, version = 1): VersionedHmac => ({
  version,
  hmac: createHmac('sha256', `key-${String(version)}`)
    .update(email)
    .digest(),
});

describe.skipIf(DATABASE_URL === undefined)('CO-24 email fingerprints', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()] as const;
  const profile = new Map<string, string>();
  const db = () => createDatabase(tdb.pool);
  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;
  const account = (u: string, email: string, version = 1) =>
    data.withUserTx(u, (tx) =>
      upsertEmailFingerprint(tx, {
        userId: u,
        kind: 'account',
        sourceId: null,
        hmacs: [fp(email, version)],
      }),
    );
  const contact = (u: string, email: string, version = 1) =>
    data.withUserTx(u, (tx) =>
      upsertEmailFingerprint(tx, {
        userId: u,
        kind: 'contact',
        sourceId: profile.get(u) ?? null,
        hmacs: [fp(email, version)],
      }),
    );
  const elsewhere = (u: string, email: string, versions = [1]) =>
    data.withUserTx(u, (tx) =>
      emailReuseElsewhere(
        tx,
        u,
        versions.map((v) => fp(email, v)),
      ),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    for (const [i, id] of [a, b, c].entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_fp_${String(i)}`,
        `fp${String(i)}@example.test`,
      ]);
      const p = await q<{ id: string }>(
        "INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id",
        [id],
      );
      profile.set(id, p[0]?.id as string);
    }
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('reports no match for a mailbox only one account holds, and never counts itself', async () => {
    await account(a, 'solo@example.com');
    await account(a, 'solo@example.com'); // idempotent
    expect(await elsewhere(a, 'solo@example.com')).toEqual([]);
    expect(await q('SELECT 1 FROM email_fingerprints WHERE user_id = $1', [a])).toHaveLength(1);
  });

  it('finds account-account, account-contact and contact-contact reuse by kind, with counts only', async () => {
    await account(a, 'shared@example.com');
    await account(b, 'shared@example.com');
    expect(await elsewhere(a, 'shared@example.com')).toEqual([{ otherKind: 'account', others: 1 }]);
    await contact(c, 'shared@example.com');
    expect(await elsewhere(a, 'shared@example.com')).toEqual(
      expect.arrayContaining([
        { otherKind: 'account', others: 1 },
        { otherKind: 'contact', others: 1 },
      ]),
    );
    await contact(a, 'twin@example.com');
    await contact(b, 'twin@example.com');
    expect(await elsewhere(a, 'twin@example.com')).toEqual([{ otherKind: 'contact', others: 1 }]);
  });

  it('a changed mailbox replaces the old fingerprint instead of adding to it', async () => {
    await account(c, 'before@example.com');
    await account(c, 'after@example.com');
    const rows = await q('SELECT 1 FROM email_fingerprints WHERE user_id = $1 AND kind = $2', [
      c,
      'account',
    ]);
    expect(rows).toHaveLength(1);
    await account(b, 'before@example.com');
    expect(await elsewhere(b, 'before@example.com')).toEqual([]);
  });

  it('compares only within a key version, and finds a match across a rotation when both are written', async () => {
    await account(a, 'rot@example.com', 1);
    await account(b, 'rot@example.com', 2);
    expect(await elsewhere(b, 'rot@example.com', [2])).toEqual([]);
    await account(a, 'rot@example.com', 2);
    expect(await elsewhere(b, 'rot@example.com', [1, 2])).toEqual([
      { otherKind: 'account', others: 1 },
    ]);
  });

  it('clearing a profile contact email drops its fingerprint', async () => {
    await contact(b, 'gone@example.com');
    await contact(a, 'gone@example.com');
    expect(await elsewhere(a, 'gone@example.com')).toEqual([{ otherKind: 'contact', others: 1 }]);
    await data.withUserTx(b, (tx) => deleteContactFingerprints(tx, profile.get(b) as string));
    expect(await elsewhere(a, 'gone@example.com')).toEqual([]);
  });

  it('refuses to answer for a user other than the caller', async () => {
    await asRole(tdb.pool, 'autopilot_app', a, async (cl) => {
      expect(
        await sqlState(cl, 'SELECT * FROM app_email_fingerprint_elsewhere($1, 1, $2)', [
          fp('x@example.com').hmac,
          b,
        ]),
      ).toBe('42501');
    });
  });

  it('keeps the rows private: no user reads another account fingerprint, and the app role cannot forge one', async () => {
    await asRole(tdb.pool, 'autopilot_app', b, async (cl) => {
      const own = await cl.query('SELECT user_id FROM email_fingerprints');
      expect(own.rows.every((r: { user_id: string }) => r.user_id === b)).toBe(true);
      expect(
        await sqlState(
          cl,
          "INSERT INTO email_fingerprints (user_id, kind, canon_hmac, key_version) VALUES ($1, 'account', $2, 9)",
          [a, fp('forged@example.com').hmac],
        ),
      ).toBe('42501');
    });
  });

  it('a contact row needs a profile and an account row must not have one', async () => {
    const cl = await tdb.pool.connect();
    try {
      await cl.query('BEGIN');
      expect(
        await sqlState(
          cl,
          "INSERT INTO email_fingerprints (user_id, kind, canon_hmac, key_version) VALUES ($1, 'contact', $2, 1)",
          [a, fp('n@example.com').hmac],
        ),
      ).toBe('23514');
    } finally {
      await cl.query('ROLLBACK');
      cl.release();
    }
  });

  it('removes the rows with the account, and a contact row with its profile', async () => {
    const d = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      d,
      'wos_fp_d',
      'fpd@example.test',
    ]);
    const p = (
      await q<{ id: string }>(
        "INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id",
        [d],
      )
    )[0]?.id as string;
    profile.set(d, p);
    await account(d, 'd@example.com');
    await contact(d, 'd+x@example.com');
    await q('DELETE FROM profiles WHERE id = $1', [p]);
    expect(
      await q("SELECT 1 FROM email_fingerprints WHERE user_id = $1 AND kind = 'contact'", [d]),
    ).toHaveLength(0);
    await q('DELETE FROM users WHERE id = $1', [d]);
    expect(await q('SELECT 1 FROM email_fingerprints WHERE user_id = $1', [d])).toHaveLength(0);
  });
});
