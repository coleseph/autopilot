/** T-934 part 3: native push registration and the revoke paths that delete the token, against real Postgres 16. Skipped when DATABASE_URL is unset. */
import { randomUUID } from 'node:crypto';
import { LocalKms } from '@autopilot/crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createDbPairingStore } from '../auth/db-stores';
import { createNotificationsService } from './service';

const it = originIt(vitestIt);
const A = randomUUID();
const B = randomUUID();
const jwk = { kty: 'EC', crv: 'P-256', x: 'x'.repeat(43), y: 'y'.repeat(43) } as const;
const APNS_TOKEN = 'ab'.repeat(32);
const FCM_TOKEN = `fcm:${'Z'.repeat(120)}`;
let hashSeed = 1;
const freshHash = () => new Uint8Array(32).fill(hashSeed++);

describe.skipIf(DATABASE_URL === undefined)('T-934 native push (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let prodApp: FastifyInstance;
  let clock = Date.parse('2026-12-25T00:00:00Z');
  const kms = new LocalKms();
  const notifyKey = kms.createKey();
  const hmacKeys = [{ version: 1, key: new Uint8Array(32).fill(9) }];
  const pairings = () => createDbPairingStore(data, () => clock);

  const pair = async (user: string, installationId?: string) =>
    (
      await pairings().create({
        userId: user,
        audience: 'mobile',
        deviceKey: { jwk, thumbprint: `thumb-${randomUUID()}` },
        deviceLabel: 'Pixel',
        tokenHash: freshHash(),
        ...(installationId === undefined ? {} : { installationId }),
      })
    ).pairingId;

  const put = (target: FastifyInstance, user: string, pairing: string | null, body: object) =>
    target.inject({
      method: 'PUT',
      url: '/v1/notifications/push/native',
      headers: { 'x-test-user': user, ...(pairing === null ? {} : { 'x-test-pairing': pairing }) },
      payload: body,
    });
  const del = (user: string, pairing: string) =>
    app.inject({
      method: 'DELETE',
      url: '/v1/notifications/push/native',
      headers: { 'x-test-user': user, 'x-test-pairing': pairing },
    });
  const status = (user: string, pairing: string) =>
    app.inject({
      method: 'GET',
      url: '/v1/notifications/push/native',
      headers: { 'x-test-user': user, 'x-test-pairing': pairing },
    });
  const rows = (user: string) =>
    tdb.pool.query<{
      id: string;
      provider: string;
      pairing_id: string;
      apns_env: string | null;
      enc_device_token: Buffer;
      device_token_hash: Buffer;
    }>(
      `SELECT id, provider, pairing_id, apns_env, enc_device_token, device_token_hash
         FROM push_subscriptions WHERE user_id = $1 AND provider <> 'webpush' ORDER BY created_at`,
      [user],
    );
  const audits = async (user: string) =>
    (
      await tdb.pool.query<{ action: string; reason: string | null; target_id: string | null }>(
        "SELECT action, reason, target_id FROM audit_events WHERE user_id = $1 AND action LIKE 'notify.push_%' ORDER BY created_at, id",
        [user],
      )
    ).rows;

  async function makeApp(production: boolean): Promise<FastifyInstance> {
    const db = { withUserTx: data.withUserTx.bind(data), ping: () => Promise.resolve() };
    return buildApp(
      testDeps({
        db,
        notifications: createNotificationsService({
          db,
          kms,
          notifyKeyId: notifyKey,
          notifyHmacKeys: hmacKeys,
          production,
        }),
        principals: {
          resolve: (h) => {
            if (typeof h['x-test-user'] !== 'string') return Promise.resolve(null);
            const at = Math.floor(Date.now() / 1000);
            const pairing = h['x-test-pairing'];
            if (typeof pairing === 'string')
              return Promise.resolve({
                userId: h['x-test-user'],
                audience: 'mobile',
                pairingId: pairing,
                authTime: at,
                stepUp: { at, method: 'passkey' as const },
              });
            return Promise.resolve({
              userId: h['x-test-user'],
              audience: 'web',
              csrfToken: 'csrf-1',
              authTime: at,
              sid: 'sid-1',
              idpUserId: `idp-${h['x-test-user']}`,
              stepUp: { at, method: 'passkey' as const },
            });
          },
        },
      }),
    );
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    }
    app = await makeApp(false);
    prodApp = await makeApp(true);
  });
  afterAll(async () => {
    await app.close();
    await prodApp.close();
    await data.close();
    await tdb.drop();
  });

  it('registers an APNs token for the bearer pairing, sealed and hashed, with a provider-only audit', async () => {
    const pid = await pair(A);
    const res = await put(app, A, pid, {
      provider: 'apns',
      token: APNS_TOKEN,
      apnsEnv: 'sandbox',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    const [row] = (await rows(A)).rows;
    expect(row).toMatchObject({ provider: 'apns', pairing_id: pid, apns_env: 'sandbox' });
    expect(row?.device_token_hash).toHaveLength(32);
    expect(row?.enc_device_token.includes(Buffer.from(APNS_TOKEN))).toBe(false);
    const opened = await kms.decrypt(notifyKey, row?.enc_device_token ?? new Uint8Array(), {
      user_id: A,
      subscription_id: row?.id ?? '',
      purpose: 'push',
    });
    expect(Buffer.from(opened).toString()).toBe(APNS_TOKEN);
    expect(await audits(A)).toEqual([
      expect.objectContaining({ action: 'notify.push_native_registered', reason: 'push_apns' }),
    ]);
    expect(JSON.stringify(await audits(A))).not.toContain(APNS_TOKEN);
    expect((await status(A, pid)).json()).toEqual({ available: true, registered: true });
  });

  it('a reinstall: the same token on a newer pairing of the same user replaces the older row', async () => {
    const older = await pair(A);
    const newer = await pair(A);
    const body = { provider: 'apns', token: 'ef'.repeat(32), apnsEnv: 'sandbox' };
    expect((await put(app, A, older, body)).statusCode).toBe(200);
    expect((await put(app, A, newer, body)).statusCode).toBe(200);
    const mine = (await rows(A)).rows.filter((r) => [older, newer].includes(r.pairing_id));
    expect(mine.map((r) => r.pairing_id)).toEqual([newer]);
  });

  it('keeps one row per pairing: a rotated token replaces the old one, and the same token again is harmless', async () => {
    const pid = await pair(A);
    const first = { provider: 'fcm', token: FCM_TOKEN };
    expect((await put(app, A, pid, first)).statusCode).toBe(200);
    expect((await put(app, A, pid, first)).statusCode).toBe(200);
    const rotated = { provider: 'fcm', token: `fcm:${'Y'.repeat(120)}` };
    expect((await put(app, A, pid, rotated)).statusCode).toBe(200);
    const mine = (await rows(A)).rows.filter((r) => r.pairing_id === pid);
    expect(mine).toHaveLength(1);
  });

  it('refuses a pairing id in the body, the web audience, a bad shape and a missing token', async () => {
    const pid = await pair(A);
    const base = { provider: 'apns', token: APNS_TOKEN, apnsEnv: 'sandbox' };
    expect((await put(app, A, pid, { ...base, pairingId: randomUUID() })).statusCode).toBe(400);
    expect((await put(app, A, null, base)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await put(app, A, pid, { ...base, token: 'zz'.repeat(40) })).statusCode).toBe(400);
    expect((await put(app, A, pid, { provider: 'apns', token: APNS_TOKEN })).statusCode).toBe(400);
    expect(
      (await put(app, A, pid, { provider: 'fcm', token: FCM_TOKEN, apnsEnv: 'sandbox' }))
        .statusCode,
    ).toBe(400);
    expect((await put(app, A, pid, { provider: 'apns', apnsEnv: 'sandbox' })).statusCode).toBe(400);
    expect((await rows(A)).rows.some((r) => r.pairing_id === pid)).toBe(false);
  });

  it('refuses a sandbox APNs token in prod, and a pairing that is not the caller’s live phone', async () => {
    const pid = await pair(A);
    const sandbox = { provider: 'apns', token: APNS_TOKEN, apnsEnv: 'sandbox' };
    expect((await put(prodApp, A, pid, sandbox)).statusCode).toBe(400);
    expect((await put(prodApp, A, pid, { ...sandbox, apnsEnv: 'production' })).statusCode).toBe(
      200,
    );
    // B presents A's pairing id as their own bearer: no live phone of theirs, so nothing is written.
    expect((await put(app, B, pid, sandbox)).statusCode).toBe(403);
    expect((await rows(B)).rows).toHaveLength(0);
    await pairings().revoke(A, pid);
    expect((await put(app, A, pid, sandbox)).statusCode).toBe(403);
  });

  it('refuses a phone paired before the pairings floor (ops:revoke pairings sets no revoked_at)', async () => {
    const pid = await pair(A);
    const body = { provider: 'apns', token: 'a1'.repeat(32), apnsEnv: 'sandbox' };
    const setFloor = (iso: string | null) =>
      tdb.pool.query(
        `INSERT INTO feature_flags (key, default_value) VALUES ('pairings.not_before', $1::jsonb)
         ON CONFLICT (key) DO UPDATE SET default_value = EXCLUDED.default_value`,
        [JSON.stringify(iso)],
      );
    try {
      await setFloor(new Date(Date.now() + 3_600_000).toISOString());
      expect((await put(app, A, pid, body)).statusCode).toBe(403);
      expect((await rows(A)).rows.some((r) => r.pairing_id === pid)).toBe(false);
      await setFloor(null);
      expect((await put(app, A, pid, body)).statusCode).toBe(200);
    } finally {
      await tdb.pool.query("DELETE FROM feature_flags WHERE key = 'pairings.not_before'");
    }
  });

  it('a revoke that is mid-commit cannot leave a push row behind (the live check locks the pairing)', async () => {
    const pid = await pair(A);
    const body = { provider: 'apns', token: 'b2'.repeat(32), apnsEnv: 'sandbox' };
    const other = await tdb.pool.connect();
    try {
      await other.query('BEGIN');
      await other.query('UPDATE extension_pairings SET revoked_at = now() WHERE pairing_id = $1', [
        pid,
      ]);
      // The register request now waits on the pairing row; the revoke commits, then it re-reads.
      const pending = put(app, A, pid, body);
      await new Promise((r) => setTimeout(r, 300));
      await other.query('COMMIT');
      expect((await pending).statusCode).toBe(403);
    } finally {
      other.release();
    }
    expect((await rows(A)).rows.some((r) => r.pairing_id === pid)).toBe(false);
  });

  it('moves a token to the account that registers it next, auditing the move without naming the old account', async () => {
    const pa = await pair(A);
    const pb = await pair(B);
    const body = { provider: 'apns', token: 'cd'.repeat(32), apnsEnv: 'production' };
    expect((await put(app, A, pa, body)).statusCode).toBe(200);
    expect((await put(app, B, pb, body)).statusCode).toBe(200);
    expect((await status(A, pa)).json()).toMatchObject({ registered: false });
    expect((await status(B, pb)).json()).toMatchObject({ registered: true });
    const moved = (await audits(B)).filter((a) => a.action === 'notify.push_token_moved');
    expect(moved).toHaveLength(1);
    expect(JSON.stringify(moved)).not.toContain(A);
  });

  it('DELETE removes the bearer’s row and audits it', async () => {
    const pid = await pair(A);
    await put(app, A, pid, { provider: 'fcm', token: FCM_TOKEN });
    expect((await del(A, pid)).statusCode).toBe(200);
    expect((await status(A, pid)).json()).toMatchObject({ registered: false });
    expect((await audits(A)).some((a) => a.action === 'notify.push_native_removed')).toBe(true);
  });

  describe('every revoke path deletes the push row in the same transaction', () => {
    const register = async (user: string, pid: string, n: number) => {
      const token = String(n).padStart(2, '0').repeat(32);
      const res = await put(app, user, pid, { provider: 'apns', token, apnsEnv: 'sandbox' });
      expect(res.statusCode).toBe(200);
    };
    const has = async (user: string, pid: string) =>
      (await rows(user)).rows.some((r) => r.pairing_id === pid);

    it('revoking a device (DELETE /v1/auth/devices/:id and the phone sign-out use it)', async () => {
      const pid = await pair(A);
      const other = await pair(A);
      await register(A, pid, 11);
      await register(A, other, 12);
      await pairings().revoke(A, pid);
      expect(await has(A, pid)).toBe(false);
      expect(await has(A, other)).toBe(true);
    });

    it('re-pairing the same install replaces the old pairing and its token', async () => {
      const install = randomUUID();
      const old = await pair(A, install);
      await register(A, old, 13);
      const fresh = await pair(A, install);
      expect(fresh).not.toBe(old);
      expect(await has(A, old)).toBe(false);
    });

    it('refresh-token reuse revokes the family and its token', async () => {
      const h1 = freshHash();
      const made = await pairings().create({
        userId: A,
        audience: 'mobile',
        deviceKey: { jwk, thumbprint: `thumb-${randomUUID()}` },
        deviceLabel: 'Pixel',
        tokenHash: h1,
      });
      await register(A, made.pairingId, 14);
      const h2 = freshHash();
      const rotate = (presented: Uint8Array, next: Uint8Array) =>
        pairings().rotate({
          userId: A,
          audience: 'mobile',
          presentedHash: presented,
          nextHash: next,
        });
      expect((await rotate(h1, h2)).kind).toBe('ok');
      clock += 10 * 60_000;
      expect((await rotate(h1, freshHash())).kind).toBe('reuse');
      expect(await has(A, made.pairingId)).toBe(false);
    });
  });
});
