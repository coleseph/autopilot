/**
 * T-728 found it: through the real routing a non-external handler runs inside the route's user
 * transaction, and the auth handlers that write their own audit and pairing rows through the
 * database stores opened a second one (TenantScopeError, 500). The step-up TOTP verify failed for
 * every user. These tests run the step-up and pairing routes over the real stores and Postgres.
 * Skipped without DATABASE_URL.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createDataAccess, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestAuth } from '../../test/auth-helpers';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createDbAuditSink, createDbDeviceStore, createDbPairingStore } from './db-stores';

const USER = randomUUID();
const IDP = 'user_idp_auth_routes';
const SID = 'sid_auth_routes';

describe.skipIf(DATABASE_URL === undefined)('auth routes over the database stores (T-728)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let grant: string | undefined;
  const call = (method: 'POST', url: string, payload: object = {}) =>
    app.inject({
      method,
      url,
      headers: {
        'x-test-user': USER,
        'x-csrf-token': 'csrf-1',
        ...(grant === undefined ? {} : { cookie: grant }),
      },
      payload,
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = createDataAccess({ connectionString: url.href });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      USER,
      IDP,
      'a@x.test',
    ]);
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    const auth = createTestAuth();
    auth.provider.factors.set(IDP, [{ id: 'totp_1' }]);
    const services = {
      ...auth.services,
      audit: createDbAuditSink(data, 'pepper'),
      pairings: createDbPairingStore(data),
      devices: createDbDeviceStore(data),
    };
    app = await buildApp(
      testDeps({
        db,
        auth: services,
        principals: {
          resolve: (h) => {
            if (h['x-test-user'] !== USER) return Promise.resolve(null);
            const cookie = typeof h.cookie === 'string' ? h.cookie : '';
            return Promise.resolve({
              userId: USER,
              audience: 'web' as const,
              csrfToken: 'csrf-1',
              sid: SID,
              idpUserId: IDP,
              authTime: Math.floor(Date.now() / 1000),
              ...(cookie === ''
                ? {}
                : { stepUp: { method: 'totp' as const, at: Math.floor(Date.now() / 1000) } }),
            });
          },
        },
      }),
    );
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('completes a TOTP step-up and writes its audit row', async () => {
    const ch = await call('POST', '/v1/auth/step-up/challenge');
    expect(ch.statusCode, ch.body).toBe(200);
    const { challengeId } = ch.json<{ challengeId: string }>();
    const ok = await call('POST', '/v1/auth/step-up/verify', { challengeId, code: '123456' });
    expect(ok.statusCode, ok.body).toBe(200);
    grant = ok.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const audit = await tdb.pool.query<{ action: string }>(
      'SELECT action FROM audit_events WHERE user_id = $1',
      [USER],
    );
    expect(audit.rows.length).toBeGreaterThan(0);
  });

  it('creates an extension pairing code after step-up', async () => {
    const verifier = randomBytes(32).toString('base64url');
    const res = await call('POST', '/v1/auth/extension/pair', {
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      deviceLabel: 'Test browser',
    });
    expect(res.statusCode, res.body).toBe(200);
    const { code } = res.json<{ code: string }>();
    const token = await app.inject({
      method: 'POST',
      url: '/v1/auth/extension/token',
      payload: { code, codeVerifier: verifier },
    });
    expect(token.statusCode, token.body).toBe(200);
  });

  it('lists and revokes the paired device', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/v1/auth/devices',
      headers: { 'x-test-user': USER },
    });
    expect(list.statusCode, list.body).toBe(200);
    const [device] = list.json<{ items: { pairingId: string }[] }>().items;
    if (device === undefined) throw new Error('no device');
    const gone = await app.inject({
      method: 'DELETE',
      url: `/v1/auth/devices/${device.pairingId}`,
      headers: {
        'x-test-user': USER,
        'x-csrf-token': 'csrf-1',
        ...(grant ? { cookie: grant } : {}),
      },
    });
    expect(gone.statusCode, gone.body).toBe(200);
  });
});
