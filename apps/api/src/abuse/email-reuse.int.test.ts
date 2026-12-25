/**
 * CO-24 (AB-06) against real Postgres: a mailbox shared between accounts raises one audit event and
 * one metric line at the account that arrives second, nothing is raised again on later sign-ins, the
 * user is never told, a cleared contact email stops matching, a failure never fails a profile save,
 * and neither the address, its canonical form nor its hash reaches a log line or an audit row.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { type DataAccess, type Tx } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import type { Logger } from '@autopilot/observability';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import type { Database } from '../deps';
import { createProfilesService } from '../profiles/service';
import { createEmailReuse, fingerprintsOf, reuseBucket } from './email-reuse';

import { originIt } from '@autopilot/observability/testing';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const it = originIt(vitestIt);
const KEYS = [
  { version: 1, key: new Uint8Array(randomBytes(32)) },
  { version: 2, key: new Uint8Array(randomBytes(32)) },
];

describe.skipIf(DATABASE_URL === undefined)('CO-24 shared mailbox signal (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let db: Database;
  const lines: { msg: string; fields: Record<string, unknown> }[] = [];
  const logger = {
    debug: () => undefined,
    info: (msg: string, fields: Record<string, unknown> = {}) => void lines.push({ msg, fields }),
    warn: (msg: string, fields: Record<string, unknown> = {}) => void lines.push({ msg, fields }),
    error: (msg: string, fields: Record<string, unknown> = {}) => void lines.push({ msg, fields }),
    child: () => logger,
  } as unknown as Logger;
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()] as const;
  const profile = new Map<string, string>();
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const reuse = () => createEmailReuse({ keys: KEYS, db, logger });
  const events = async (user: string) =>
    q<{ target_type: string; target_id: string; actor: string }>(
      "SELECT target_type, target_id, actor FROM audit_events WHERE user_id = $1 AND action = 'abuse.email_reuse'",
      [user],
    );
  const reuseLines = () => lines.filter((l) => l.fields['event'] === 'email.reuse');

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    db = { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() };
    for (const [i, id] of [a, b, c].entries()) {
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_reuse_${String(i)}`,
        `reuse${String(i)}@x.test`,
      ]);
      profile.set(
        id,
        (
          await q<{ id: string }>(
            "INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id",
            [id],
          )
        )[0]?.id ?? '',
      );
    }
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('buckets counts coarsely', () => {
    expect([0, 1, 2, 4, 5, 10].map(reuseBucket)).toEqual(['1', '1', '2-4', '2-4', '5+', '5+']);
  });

  it('fingerprints one mailbox identically however it is written, under every key version', () => {
    const x = fingerprintsOf('Jo.Hn+jobs@gmail.com', KEYS);
    const y = fingerprintsOf('john@googlemail.com', KEYS);
    expect(x).toEqual(y);
    expect(x?.map((f) => f.version)).toEqual([1, 2]);
    expect(fingerprintsOf('not an email', KEYS)).toBeNull();
  });

  it('raises one signal at the account that arrives second, and not again on later sign-ins', async () => {
    lines.length = 0;
    await reuse().account(a, 'Shared.Person@gmail.com');
    expect(await events(a)).toEqual([]);
    await reuse().account(b, 'sharedperson+b@googlemail.com');
    expect(await events(b)).toEqual([
      { target_type: 'email_reuse', target_id: 'account~account:1', actor: 'system:email_reuse' },
    ]);
    expect(reuseLines().map((l) => [l.fields['pair'], l.fields['bucket']])).toEqual([
      ['account~account', '1'],
    ]);
    await reuse().account(b, 'sharedperson+b@googlemail.com');
    await reuse().account(a, 'Shared.Person@gmail.com');
    expect(await events(b)).toHaveLength(1);
    expect(await events(a)).toEqual([]); // the first account is not accused by a later arrival
    // CO-27: only the account that arrived second is flagged, once, with an audit row and no detail.
    const flagged = (u: string) =>
      q<{ f: boolean }>('SELECT app_account_is_flagged($1) AS f', [u]).then(
        (r) => r[0]?.f === true,
      );
    expect(await flagged(b)).toBe(true);
    expect(await flagged(a)).toBe(false);
    const audits = (u: string) =>
      q<{ target_id: string | null }>(
        "SELECT target_id FROM audit_events WHERE user_id = $1 AND action = 'abuse.account_flagged'",
        [u],
      );
    expect(await audits(b)).toEqual([{ target_id: null }]);
    expect(await audits(a)).toEqual([]);
  });

  it('matches a contact email against another account and clears when the override is removed', async () => {
    lines.length = 0;
    await reuse().account(c, 'owner@example.com');
    await data.withUserTx(a, (tx) =>
      reuse().contact(tx, a, profile.get(a) ?? '', 'owner+jobs@example.com'),
    );
    expect(await events(a)).toEqual([
      { target_type: 'email_reuse', target_id: 'contact~account:1', actor: 'system:email_reuse' },
    ]);
    await data.withUserTx(a, (tx) => reuse().contact(tx, a, profile.get(a) ?? '', null));
    expect(
      await q("SELECT 1 FROM email_fingerprints WHERE user_id = $1 AND kind = 'contact'", [a]),
    ).toHaveLength(0);
  });

  it('a profile save raises the signal, and a failing check never fails the save', async () => {
    const svc = createProfilesService({ emailReuse: reuse() });
    const ctx = { userId: b, traceId: testTraceOrigin().traceId };
    await q('UPDATE users SET email = $1 WHERE id = $2', ['owner@example.com', b]);
    const p = await data.withUserTx(b, (tx) =>
      svc.create(tx, ctx, { name: 'Second', contactEmailOverride: 'owner+two@example.com' }),
    );
    expect(p.contactEmailOverride).toBe('owner+two@example.com');
    expect((await events(b)).map((e) => e.target_id)).toContain('contact~account:1');
    // A transaction that cannot take a savepoint stands in for a failing fingerprint write.
    await expect(
      data.withUserTx(b, async (tx) =>
        createEmailReuse({ keys: KEYS, db, logger }).contact(
          {
            ...(tx as object),
            transaction: () => Promise.reject(new Error('boom')),
          } as unknown as Tx,
          b,
          p.id,
          'owner+three@example.com',
        ),
      ),
    ).resolves.toBeUndefined();
  });

  it('puts no address, canonical form or hash in any log line or audit row', async () => {
    const secrets = ['sharedperson', 'owner', 'jobs', '@gmail.com', '@example.com'];
    for (const f of fingerprintsOf('owner@example.com', KEYS) ?? [])
      secrets.push(Buffer.from(f.hmac).toString('hex'), Buffer.from(f.hmac).toString('base64'));
    const text =
      JSON.stringify(lines) +
      JSON.stringify(
        await q('SELECT * FROM audit_events WHERE action = $1', ['abuse.email_reuse']),
      );
    for (const s of secrets) expect(text.includes(s), s).toBe(false);
  });
});
