/**
 * T-955 API against real Postgres (part 1): the routes' authorisation matrix (AC 3: step-up to turn on
 * or widen, none to narrow or withdraw, the extension can only withdraw), the server deciding what
 * widens field by field (conditions 4 and 8), a stale text version (condition 9), ids that must belong
 * to the user or exist (conditions 5 and 10), one audit row per change that carries names and counts and
 * never text, companies or answers (condition 6), and `/v1/auth/me` asking once per version.
 */
import { randomUUID } from 'node:crypto';
import { SEND_APPROVAL_TEXT, SEND_APPROVAL_VERSION, type SendScope } from '@autopilot/contracts';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { installTestTracer } from '@autopilot/observability/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createProfilesService } from '../profiles/service';
import { createSendApprovalService } from './service';

const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-955 send approval API (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let pa1: string;
  let pa2: string;
  let pb: string;
  let c1: string;
  let c2: string;

  type Mode = 'web' | 'no-step-up' | 'extension' | 'mobile';
  const call = (user: string, method: string, url: string, body?: object, mode: Mode = 'web') =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-test-mode': mode, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });
  const scope = (over: Partial<SendScope> = {}): SendScope => ({
    profileIds: [pa1],
    dailyLimit: 5,
    minFit: 70,
    excludedCompanyIds: [],
    answerGroups: ['contact', 'history'],
    ...over,
  });
  const grant = (s: SendScope, mode: Mode = 'web', version = SEND_APPROVAL_VERSION) =>
    call(A, 'PUT', '/v1/send-approval', { version, scope: s, client: 'web' }, mode);
  const narrow = (s: SendScope, mode: Mode = 'web') =>
    call(A, 'PATCH', '/v1/send-approval', { scope: s }, mode);
  const audit = async () =>
    (
      await tdb.pool.query<{
        action: string;
        user_id: string;
        target_type: string;
        target_id: string;
        reason: string;
        trace_id: string | null;
      }>(
        "SELECT action, user_id, target_type, target_id, reason, trace_id FROM audit_events WHERE action LIKE 'send_approval.%' ORDER BY created_at, id",
      )
    ).rows;
  const meOf = async (user: string) =>
    (await call(user, 'GET', '/v1/auth/me')).json<{
      sendApproval: { ask: boolean; status: string };
    }>().sendApproval;
  const one = async (sql: string, values: unknown[]) =>
    (await tdb.pool.query<{ id: string }>(sql, values)).rows[0]?.id ?? '';

  beforeAll(async () => {
    installTestTracer();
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
    const profile = (u: string, n: string) =>
      one('INSERT INTO profiles (user_id, name) VALUES ($1, $2) RETURNING id', [u, n]);
    pa1 = await profile(A, 'One');
    pa2 = await profile(A, 'Two');
    pb = await profile(B, 'Other');
    c1 = await one("INSERT INTO companies (name) VALUES ('Acme Secret Co') RETURNING id", []);
    c2 = await one("INSERT INTO companies (name) VALUES ('Globex Secret Co') RETURNING id", []);
    const now = (): number => Math.floor(Date.now() / 1000);
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        profiles: createProfilesService(),
        sendApproval: createSendApprovalService(),
        principals: {
          resolve: (h) => {
            const user = h['x-test-user'];
            if (typeof user !== 'string') return Promise.resolve(null);
            if (h['x-test-mode'] === 'extension')
              return Promise.resolve({
                userId: user,
                audience: 'extension',
                pairingId: randomUUID(),
              });
            if (h['x-test-mode'] === 'mobile')
              return Promise.resolve({
                userId: user,
                audience: 'mobile',
                pairingId: randomUUID(),
                authTime: now(),
                stepUp: { at: now(), method: 'passkey' as const },
              });
            return Promise.resolve({
              userId: user,
              audience: 'web',
              csrfToken: 'csrf-1',
              sid: 'sid-send',
              authTime: now(),
              ...(h['x-test-mode'] === 'no-step-up'
                ? {}
                : { stepUp: { method: 'passkey' as const, at: now() } }),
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

  it('needs a session and a CSRF token', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/send-approval' })).statusCode).toBe(401);
    const noCsrf = await app.inject({
      method: 'DELETE',
      url: '/v1/send-approval',
      headers: { 'x-test-user': A },
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it('asks a new account once, and serves the current text', async () => {
    expect(await meOf(A)).toEqual({ ask: true, status: 'none' });
    const got = await call(A, 'GET', '/v1/send-approval');
    expect(got.statusCode, got.body).toBe(200);
    expect(got.json()).toMatchObject({
      version: SEND_APPROVAL_VERSION,
      approval: null,
      ask: true,
      text: { title: SEND_APPROVAL_TEXT.title },
    });
  });

  it('refuses to turn on without step-up, and from the extension (T-955 AC 3)', async () => {
    const res = await grant(scope(), 'no-step-up');
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('step_up_required');
    expect((await grant(scope(), 'extension')).statusCode).toBe(403);
    expect((await narrow(scope(), 'extension')).statusCode).toBe(403);
    // The phone and the extension side panel may read the status, but nothing but the web turns
    // sending on or changes the scope, even from a phone that has just passed a step-up.
    expect((await grant(scope(), 'mobile')).statusCode).toBe(403);
    expect((await narrow(scope(), 'mobile')).statusCode).toBe(403);
    for (const mode of ['extension', 'mobile'] as const) {
      const read = await call(A, 'GET', '/v1/send-approval', undefined, mode);
      expect(read.statusCode, mode).toBe(200);
      expect(read.json()).toMatchObject({ approval: null, ask: true });
    }
    expect(await meOf(A)).toEqual({ ask: true, status: 'none' });
    expect(await audit()).toEqual([]);
  });

  it('refuses a stale text version with 409 and stores nothing (condition 9)', async () => {
    const res = await grant(scope(), 'web', SEND_APPROVAL_VERSION + 1);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json<{ error: { details: { code: string }[] } }>().error.details[0]?.code).toBe(
      'stale_text',
    );
    expect(await audit()).toEqual([]);
  });

  it('rejects unknown keys, bad ranges, another user\u2019s profile and unknown companies with 400 (conditions 5 and 10)', async () => {
    const body = (s: object, extra: object = {}) => ({
      version: SEND_APPROVAL_VERSION,
      scope: s,
      client: 'web',
      ...extra,
    });
    for (const b of [
      body(scope(), { extra: 1 }),
      body({ ...scope(), dailyLimit: 21 }),
      body({ ...scope(), minFit: 101 }),
      body({ ...scope(), profileIds: [] }),
      body({ ...scope(), answerGroups: ['contact', 'certify'] }),
      body(scope({ profileIds: [pb] })),
      body(scope({ excludedCompanyIds: [randomUUID()] })),
    ]) {
      expect((await call(A, 'PUT', '/v1/send-approval', b)).statusCode, JSON.stringify(b)).toBe(
        400,
      );
    }
    expect(await audit()).toEqual([]);
  });

  it('turns on with step-up: one grant audit row with counts, the client and the trace id (T-955 AC 3, condition 6)', async () => {
    const res = await grant(scope({ excludedCompanyIds: [c1] }));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      ask: false,
      approval: { status: 'active', textVersion: SEND_APPROVAL_VERSION, scope: { dailyLimit: 5 } },
    });
    expect(await meOf(A)).toEqual({ ask: false, status: 'active' });
    const rows = await audit();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'send_approval.grant',
      user_id: A,
      target_type: 'send_approval',
      target_id: `v${String(SEND_APPROVAL_VERSION)}:profiles=1,groups=2,excluded=1`,
      reason: 'client_web',
    });
    expect(rows[0]?.trace_id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('keeps each user\u2019s approval to themselves', async () => {
    expect(await meOf(B)).toEqual({ ask: true, status: 'none' });
    const other = await call(B, 'GET', '/v1/send-approval');
    expect(other.json<{ approval: unknown }>().approval).toBeNull();
    expect((await call(B, 'DELETE', '/v1/send-approval')).statusCode).toBe(404);
  });

  it('narrows without step-up, and an unchanged scope writes nothing (T-955 AC 3)', async () => {
    const same = await narrow(scope({ excludedCompanyIds: [c1] }), 'no-step-up');
    expect(same.statusCode, same.body).toBe(200);
    expect((await audit()).length).toBe(1);
    const res = await narrow(
      scope({ dailyLimit: 3, minFit: 80, answerGroups: ['contact'], excludedCompanyIds: [c1, c2] }),
      'no-step-up',
    );
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      approval: { scope: { dailyLimit: 3, minFit: 80, answerGroups: ['contact'] } },
    });
    const last = (await audit()).at(-1);
    expect(last).toMatchObject({
      action: 'send_approval.narrow',
      target_id: `v${String(SEND_APPROVAL_VERSION)}:answerGroups,dailyLimit,excludedCompanyIds,minFit`,
    });
  });

  it('answers 409 for each widening field, even beside a narrowing one (conditions 4 and 8)', async () => {
    const current = scope({
      dailyLimit: 3,
      minFit: 80,
      answerGroups: ['contact'],
      excludedCompanyIds: [c1, c2],
    });
    const widenings: [string, Partial<SendScope>][] = [
      ['profileIds', { profileIds: [pa1, pa2] }],
      ['profileIds', { profileIds: [pa2] }],
      ['answerGroups', { answerGroups: ['contact', 'self_id'] }],
      ['answerGroups', { answerGroups: ['history'] }],
      ['dailyLimit', { dailyLimit: 4 }],
      ['minFit', { minFit: 79 }],
      ['excludedCompanyIds', { excludedCompanyIds: [c1] }],
      ['excludedCompanyIds', { excludedCompanyIds: [c1, randomUUID()] }],
    ];
    for (const [field, patch] of widenings) {
      // Each request also narrows another field, which must not hide the widening.
      const narrowing = field === 'dailyLimit' ? { minFit: 90 } : { dailyLimit: 2 };
      const res = await narrow({ ...current, ...narrowing, ...patch }, 'web');
      expect(res.statusCode, `${field} ${JSON.stringify(patch)}: ${res.body}`).toBe(409);
      const codes = res
        .json<{ error: { details: { path: string; code: string }[] } }>()
        .error.details.map((d) => `${d.path}:${d.code}`);
      expect(codes, field).toContain(`body.scope.${field}:needs_step_up_route`);
    }
    // Nothing changed, nothing audited beyond grant and narrow.
    expect((await audit()).map((r) => r.action)).toEqual([
      'send_approval.grant',
      'send_approval.narrow',
    ]);
  });

  it('widens only through grant with step-up: a new approval, one widen audit row', async () => {
    const before = (
      await tdb.pool.query<{ approval_id: string }>(
        'SELECT approval_id FROM send_approvals WHERE user_id = $1',
        [A],
      )
    ).rows[0]?.approval_id;
    const widened = scope({ profileIds: [pa1, pa2], dailyLimit: 6 });
    expect((await grant(widened, 'no-step-up')).statusCode).toBe(403);
    const res = await grant(widened);
    expect(res.statusCode, res.body).toBe(200);
    const after = (
      await tdb.pool.query<{ approval_id: string }>(
        'SELECT approval_id FROM send_approvals WHERE user_id = $1',
        [A],
      )
    ).rows[0]?.approval_id;
    expect(after).not.toBe(before);
    expect((await audit()).at(-1)).toMatchObject({
      action: 'send_approval.widen',
      target_id: `v${String(SEND_APPROVAL_VERSION)}:profiles=2,groups=2,excluded=0`,
    });
    // A grant that widens nothing on an active approval is refused: narrow instead.
    const again = await grant(scope({ profileIds: [pa1] }));
    expect(again.statusCode, again.body).toBe(409);
    expect(again.json<{ error: { details: { code: string }[] } }>().error.details[0]?.code).toBe(
      'not_widening',
    );
  });

  it('withdraws without step-up, from the web or the extension, and reports no one already sending (T-955 AC 3)', async () => {
    // The extension is named from its auth audience: a query that claims another client changes nothing.
    const res = await call(A, 'DELETE', '/v1/send-approval?client=android', undefined, 'extension');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ alreadySending: 0 });
    expect(await meOf(A)).toEqual({ ask: false, status: 'withdrawn' });
    expect((await audit()).at(-1)).toMatchObject({
      action: 'send_approval.withdraw',
      reason: 'client_extension',
      target_id: `v${String(SEND_APPROVAL_VERSION)}`,
    });
    // Nothing active to withdraw or narrow any more.
    expect((await call(A, 'DELETE', '/v1/send-approval')).statusCode).toBe(404);
    expect((await narrow(scope({ dailyLimit: 1 }))).statusCode).toBe(404);
  });

  it('turns on again after a withdrawal with a new grant that uses the current text', async () => {
    expect((await grant(scope(), 'web', SEND_APPROVAL_VERSION + 1)).statusCode).toBe(409);
    const res = await grant(scope());
    expect(res.statusCode, res.body).toBe(200);
    expect(await meOf(A)).toEqual({ ask: false, status: 'active' });
    expect((await audit()).at(-1)?.action).toBe('send_approval.grant');
  });

  it('stops from the phone without step-up, records the phone as the client, and the web can turn it on again (T-955)', async () => {
    const res = await call(A, 'DELETE', '/v1/send-approval?client=ios', undefined, 'mobile');
    expect(res.statusCode, res.body).toBe(200);
    expect(await meOf(A)).toEqual({ ask: false, status: 'withdrawn' });
    expect((await audit()).at(-1)).toMatchObject({
      action: 'send_approval.withdraw',
      reason: 'client_ios',
    });
    expect((await call(A, 'DELETE', '/v1/send-approval', undefined, 'mobile')).statusCode).toBe(
      404,
    );
    expect((await grant(scope())).statusCode).toBe(200);
  });

  it('never writes the text, a company name or an answer to audit (condition 6)', async () => {
    const blob = JSON.stringify(await audit());
    for (const s of [
      'Acme Secret Co',
      'Globex Secret Co',
      SEND_APPROVAL_TEXT.intro,
      SEND_APPROVAL_TEXT.title,
    ])
      expect(blob).not.toContain(s);
    expect(blob).not.toContain(c1);
    expect(blob).not.toContain(pa1);
  });
});
