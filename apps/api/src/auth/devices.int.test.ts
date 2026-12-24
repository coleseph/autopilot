/**
 * T-510 CO-21 (docs/design/T-510-new-device.md D3, D6), real Postgres 16: the device row and its
 * outbox message are written in one user transaction, a held device queues one delayed summary
 * per window, and a failed outbox write rolls the device row back so the notice is never lost.
 */
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { createDbDeviceStore, createDbPairingStore } from './db-stores.js';
import { deviceHash, newDeviceId } from './devices.js';
import { deriveCounterSubkeys } from './subkeys.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-510 CO-21 DeviceStore on Postgres', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let user: string;
  const key = deriveCounterSubkeys('counter-'.padEnd(32, 'x')).device;
  const T0 = new Date('2026-12-19T12:00:00Z');

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    user = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      `person-${user}@example.test`,
    ]);
  });

  const outbox = async () =>
    (
      await tdb.pool.query<{
        topic: string;
        payload: { others?: number };
        available_at: Date | null;
        idempotency_key: string;
      }>(
        'SELECT topic, payload, available_at, idempotency_key FROM outbox WHERE user_id = $1 ORDER BY created_at, id',
        [user],
      )
    ).rows;
  const sign = (at: Date, signUp = false, id = newDeviceId()) =>
    createDbDeviceStore(data).recordSignIn({
      userId: user,
      deviceHash: deviceHash(key, user, id),
      signUp,
      browser: 'firefox',
      os: 'linux',
      now: at,
    });

  it('T-510: test for CO-21 writes the notice in the same transaction as the device row', async () => {
    const id = newDeviceId();
    expect(await sign(T0, true, id)).toBe('sign_up');
    expect(await outbox()).toEqual([]);
    expect(await sign(new Date(T0.getTime() + 1000), false, id)).toBe('known');
    expect(await sign(new Date(T0.getTime() + 2000))).toBe('notify');
    const rows = await outbox();
    expect(rows.map((r) => r.topic)).toEqual(['notify.new_sign_in']);
    expect(rows[0]?.payload).toMatchObject({ browser: 'firefox', os: 'linux', others: 0 });
  });

  it('T-805: the notify.new_phone outbox row of a phone pairing carries the request origin', async () => {
    const jwk = { kty: 'EC', crv: 'P-256', x: 'x'.repeat(43), y: 'y'.repeat(43) } as const;
    const made = await createDbPairingStore(data, () => T0.getTime()).create({
      audience: 'mobile',
      deviceKey: { jwk, thumbprint: 'thumb-805' },
      userId: user,
      deviceLabel: 'Pixel',
      tokenHash: new Uint8Array(32).fill(7),
    });
    const rows = (
      await tdb.pool.query<{ topic: string; payload: { trace?: { traceparent?: string } } }>(
        'SELECT topic, payload FROM outbox WHERE user_id = $1',
        [user],
      )
    ).rows;
    expect(rows.map((r) => r.topic)).toEqual(['notify.new_phone']);
    expect(rows[0]?.payload.trace?.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/u);
    expect(made.pairingId).toBeTruthy();
  });

  it('queues one delayed summary per window for held devices', async () => {
    for (let i = 0; i < 5; i++)
      expect(await sign(new Date(T0.getTime() + i * 1000))).toBe('notify');
    expect(await sign(new Date(T0.getTime() + 10_000))).toBe('held');
    expect(await sign(new Date(T0.getTime() + 11_000))).toBe('held');
    const summaries = (await outbox()).filter((r) => r.topic === 'notify.new_sign_in_summary');
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.available_at?.toISOString()).toBe(
      new Date(T0.getTime() + 60 * 60_000).toISOString(),
    );
    expect(summaries[0]?.idempotency_key).toBe(
      `new_sign_in:summary:${user}:${String(T0.getTime() + 60 * 60_000)}`,
    );
  });

  it('rolls the device row back when the outbox write fails, so the next sign-in notifies again', async () => {
    await tdb.pool.query(
      `CREATE OR REPLACE FUNCTION t510_fail_outbox() RETURNS trigger LANGUAGE plpgsql AS
         $$ BEGIN RAISE EXCEPTION 'outbox down'; END $$`,
    );
    await tdb.pool.query(
      'CREATE TRIGGER t510_fail BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION t510_fail_outbox()',
    );
    const id = newDeviceId();
    try {
      await expect(sign(T0, false, id)).rejects.toThrow();
    } finally {
      await tdb.pool.query('DROP TRIGGER t510_fail ON outbox');
    }
    const rows = await tdb.pool.query('SELECT 1 FROM known_devices WHERE user_id = $1', [user]);
    expect(rows.rowCount).toBe(0);
    expect(await sign(new Date(T0.getTime() + 1000), false, id)).toBe('notify');
  });
});
