/** T-512 user-side support access API against real Postgres 16 (RLS, limits, audit). Skipped when DATABASE_URL is unset. */
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createSupportService } from './service';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const A = randomUUID();
const B = randomUUID();
const STAFF = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-512 support access API (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;

  const call = (
    user: string,
    method: string,
    url: string,
    body?: object,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1', ...headers },
      ...(body ? { payload: body } : {}),
    });
  const create = (user: string, body: object = { scopes: ['account'], duration: '1h' }) =>
    call(user, 'POST', '/v1/support/grants', body);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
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
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        support: createSupportService(),
        principals: {
          resolve: (h) => {
            if (typeof h['x-test-user'] !== 'string') return Promise.resolve(null);
            const at = Math.floor(Date.now() / 1000) - Number(h['x-test-auth-age'] ?? 0);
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
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('creating a grant needs step-up', async () => {
    const stale = await call(
      A,
      'POST',
      '/v1/support/grants',
      { scopes: ['account'], duration: '1h' },
      { 'x-test-auth-age': '900' },
    );
    expect(stale.statusCode).toBe(403);
    expect(stale.json<{ error: { code: string } }>().error.code).toBe('step_up_required');
  });

  it('creates, lists and audits a grant; the duration sets the expiry', async () => {
    const res = await create(A, {
      scopes: ['account', 'account', 'inbox_summary'],
      duration: '24h',
      ticketRef: 'T-1234',
    });
    expect(res.statusCode, res.body).toBe(200);
    const g = res.json<{
      id: string;
      scopes: string[];
      expiresAt: string;
      createdAt: string;
      ticketRef: string;
    }>();
    expect(g.scopes.sort()).toEqual(['account', 'inbox_summary']);
    expect(g.ticketRef).toBe('T-1234');
    expect(new Date(g.expiresAt).getTime() - new Date(g.createdAt).getTime()).toBeGreaterThan(
      23.9 * 3_600_000,
    );
    const list = await call(A, 'GET', '/v1/support/grants');
    expect(list.json<{ items: { id: string }[] }>().items.map((x) => x.id)).toContain(g.id);
    const audit = await tdb.pool.query(
      "select actor, target_id from audit_events where user_id = $1 and action = 'support.grant.create'",
      [A],
    );
    expect(audit.rows).toEqual([{ actor: `user:${A}`, target_id: g.id }]);
  });

  it('rejects unknown scopes, a 7-day duration and a malformed ticket reference', async () => {
    expect((await create(B, { scopes: ['everything'], duration: '1h' })).statusCode).toBe(400);
    expect((await create(B, { scopes: ['account'], duration: '168h' })).statusCode).toBe(400);
    expect(
      (await create(B, { scopes: ['account'], duration: '1h', ticketRef: 'no spaces allowed' }))
        .statusCode,
    ).toBe(400);
    expect((await create(B, { scopes: [], duration: '1h' })).statusCode).toBe(400);
  });

  it('allows at most three active grants, and revoking frees a slot', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await create(B)).json<{ id: string }>().id);
    const fourth = await create(B);
    expect(fourth.statusCode).toBe(409);
    const revoked = await call(B, 'DELETE', `/v1/support/grants/${ids[0]}`);
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect(revoked.json<{ revokedAt: string | null }>().revokedAt).not.toBeNull();
    expect((await create(B)).statusCode).toBe(200);
    // revoking again is a no-op
    expect((await call(B, 'DELETE', `/v1/support/grants/${ids[0]}`)).statusCode).toBe(200);
    const audits = await tdb.pool.query<{ n: number }>(
      "select count(*)::int as n from audit_events where user_id = $1 and action = 'support.grant.revoke'",
      [B],
    );
    expect(audits.rows[0]?.n).toBe(1);
  });

  it('revoke needs no step-up and works on a stale session', async () => {
    const g = (await create(A)).json<{ id: string }>();
    const res = await call(A, 'DELETE', `/v1/support/grants/${g.id}`, undefined, {
      'x-test-auth-age': '9000',
    });
    expect(res.statusCode, res.body).toBe(200);
  });

  it("another user's grant is a 404 and cannot be revoked", async () => {
    const g = (await create(A)).json<{ id: string }>();
    expect((await call(B, 'DELETE', `/v1/support/grants/${g.id}`)).statusCode).toBe(404);
    const row = await tdb.pool.query<{ revoked_at: Date | null }>(
      'select revoked_at from support_access_grants where id = $1',
      [g.id],
    );
    expect(row.rows[0]?.revoked_at).toBeNull();
  });

  it('expired and revoked grants drop out of the list', async () => {
    const C = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      C,
      'w_c',
      'c@x.test',
    ]);
    await tdb.pool.query(
      "insert into support_access_grants (user_id, scopes, expires_at) values ($1, array['account'], now() - interval '1 minute')",
      [C],
    );
    expect((await call(C, 'GET', '/v1/support/grants')).json<{ items: unknown[] }>().items).toEqual(
      [],
    );
  });

  it('activity shows support views with a short agent label, never an email, and only my own rows', async () => {
    await tdb.pool.query(
      "insert into staff_users (id, auth_subject, email, role) values ($1, 'sub-x', 'agent@corp.test', 'support')",
      [STAFF],
    );
    const g = (await create(A, { scopes: ['account'], duration: '1h' })).json<{ id: string }>();
    await tdb.pool.query(
      "select set_config('app.staff_id', $1, false), set_config('app.trace_id', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', false)",
      [STAFF],
    );
    await tdb.pool.query('select * from support_read_account($1, $2)', [A, g.id]);
    const res = await call(A, 'GET', '/v1/support/activity');
    expect(res.statusCode, res.body).toBe(200);
    const items = res.json<{
      items: {
        action: string;
        agent: string | null;
        scope: string | null;
        grantId: string | null;
      }[];
    }>().items;
    const view = items.find((i) => i.action === 'support.data.view');
    expect(view).toMatchObject({ scope: 'account', grantId: g.id });
    expect(view?.agent).toBe(`Support agent #${STAFF.slice(0, 8)}`);
    expect(JSON.stringify(items)).not.toContain('agent@corp.test');
    const other = await call(B, 'GET', '/v1/support/activity');
    expect(
      other
        .json<{ items: { action: string }[] }>()
        .items.some((i) => i.action === 'support.data.view'),
    ).toBe(false);
  });

  it('activity pages with a cursor', async () => {
    const first = await call(A, 'GET', '/v1/support/activity?limit=1');
    const body = first.json<{ items: unknown[]; nextBefore: string | null }>();
    expect(body.items).toHaveLength(1);
    expect(body.nextBefore).not.toBeNull();
    const second = await call(
      A,
      'GET',
      `/v1/support/activity?limit=1&before=${encodeURIComponent(body.nextBefore ?? '')}`,
    );
    expect(second.statusCode).toBe(200);
  });
});
