/**
 * T-924 API against real Postgres (tests 2 to 4): the routes record, read and withdraw the answer on
 * the real app login; each writes one audit row carrying the version, the client and the trace id
 * and never the disclosure text; `/v1/auth/me` asks once and again only when the version moves.
 */
import { randomUUID } from 'node:crypto';
import { AI_CONSENT_VERSION, AI_DISCLOSURE } from '@autopilot/contracts';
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
import { createAiConsentService } from './service';

const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-924 AI consent (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;

  const call = (user: string, method: string, url: string, body?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });
  const audit = async () =>
    (
      await tdb.pool.query<{
        action: string;
        user_id: string;
        actor: string;
        target_type: string;
        target_id: string;
        reason: string;
        trace_id: string | null;
      }>(
        "SELECT action, user_id, actor, target_type, target_id, reason, trace_id FROM audit_events WHERE action LIKE 'ai_consent.%' ORDER BY created_at, id",
      )
    ).rows;
  const me = async (user: string) =>
    (await call(user, 'GET', '/v1/auth/me')).json<{
      aiAllowed: boolean;
      aiConsent: { ask: boolean; answer: string | null; version: number };
    }>();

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
      await tdb.pool.query("INSERT INTO profiles (user_id, name) VALUES ($1, 'Nurse')", [id]);
    }
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        profiles: createProfilesService(),
        aiConsent: createAiConsentService(),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web',
                    csrfToken: 'csrf-1',
                    sid: 'sid-consent',
                    authTime: Math.floor(Date.now() / 1000),
                  }
                : null,
            ),
        },
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('asks a new account once: me says ask, with no answer and not allowed (AC 4)', async () => {
    expect(await me(A)).toMatchObject({
      aiAllowed: false,
      aiConsent: { ask: true, answer: null, version: AI_CONSENT_VERSION },
    });
    const got = await call(A, 'GET', '/v1/ai-consent');
    expect(got.statusCode, got.body).toBe(200);
    const view = got.json<{
      version: number;
      answer: string | null;
      answeredVersion: number | null;
      disclosure: { providers: { name: string }[]; neverSent: string[] };
    }>();
    expect(view).toMatchObject({
      version: AI_CONSENT_VERSION,
      answer: null,
      answeredVersion: null,
    });
    expect(view.disclosure.providers.map((p) => p.name)).toEqual(
      AI_DISCLOSURE.providers.map((p) => p.name),
    );
    expect(view.disclosure.neverSent.length).toBeGreaterThan(0);
  });

  it('refuses a stale version with a 409 and stores nothing', async () => {
    const res = await call(A, 'PUT', '/v1/ai-consent', {
      answer: 'granted',
      version: AI_CONSENT_VERSION + 1,
      client: 'web',
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json<{ error: { details: { code: string }[] } }>().error.details[0]?.code).toBe(
      'stale_disclosure',
    );
    expect((await call(A, 'GET', '/v1/ai-consent')).json<{ answer: unknown }>().answer).toBeNull();
    expect(await audit()).toEqual([]);
  });

  it('rejects unknown keys and unknown clients', async () => {
    for (const body of [
      { answer: 'granted', version: AI_CONSENT_VERSION, client: 'web', extra: 1 },
      { answer: 'granted', version: AI_CONSENT_VERSION, client: 'desktop' },
      { answer: 'maybe', version: AI_CONSENT_VERSION, client: 'web' },
    ]) {
      expect((await call(A, 'PUT', '/v1/ai-consent', body)).statusCode).toBe(400);
    }
  });

  it('records a grant with one audit row carrying the version, the client and the trace id (AC 3)', async () => {
    const res = await call(A, 'PUT', '/v1/ai-consent', {
      answer: 'granted',
      version: AI_CONSENT_VERSION,
      client: 'ios',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ answer: 'granted', answeredVersion: AI_CONSENT_VERSION });
    expect(await me(A)).toMatchObject({
      aiAllowed: true,
      aiConsent: { ask: false, answer: 'granted' },
    });
    const rows = await audit();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'ai_consent.grant',
      user_id: A,
      actor: `user:${A}`,
      target_type: 'ai_consent',
      target_id: `v${String(AI_CONSENT_VERSION)}`,
      reason: 'client_ios',
    });
    // The API's request span (T-805) is the trace the audit row carries: a uuid, never null.
    expect(rows[0]?.trace_id).toMatch(/^[0-9a-f]{32}$/);
    // Never the disclosure text.
    for (const sentence of [...AI_DISCLOSURE.sent, ...AI_DISCLOSURE.neverSent])
      expect(JSON.stringify(rows)).not.toContain(sentence);
  });

  it('asks for a fresh match on a grant, and only for that person', async () => {
    const { rows } = await tdb.pool.query<{ user_id: string; asked: boolean }>(
      `SELECT user_id, match_requested_at IS NOT NULL AS asked FROM profiles ORDER BY asked`,
    );
    expect(rows).toEqual([
      { user_id: B, asked: false },
      { user_id: A, asked: true },
    ]);
  });

  it("keeps each user's answer to themselves", async () => {
    expect(await me(B)).toMatchObject({ aiAllowed: false, aiConsent: { ask: true } });
  });

  it('withdraws: declined at the current version, the answer is not asked again, one audit row (AC 2, 3)', async () => {
    // T-979 AC 8: each person holds a stored model answer when A withdraws.
    for (const u of [A, B]) {
      await tdb.pool.query(
        `INSERT INTO matches (user_id, profile_id, policy_version, status, score, components,
                              rerank_key, rerank_tries, rerank_tried_at)
         SELECT $1, id, 'p1', 'scored', 70,
                '{"rerank": {"value": 5, "note": "model words"}}'::jsonb, 'k1', 0, now()
           FROM profiles WHERE user_id = $1`,
        [u],
      );
    }
    await tdb.pool.query('UPDATE profiles SET match_requested_at = NULL');
    const res = await call(A, 'DELETE', '/v1/ai-consent?client=web');
    expect(res.statusCode, res.body).toBe(200);
    const kept = await tdb.pool.query<{
      user_id: string;
      key: string | null;
      rerank: { value: number | null; note: string };
    }>(
      "SELECT user_id, rerank_key AS key, components -> 'rerank' AS rerank FROM matches ORDER BY user_id",
    );
    expect(kept.rows.find((r) => r.user_id === A)).toMatchObject({
      key: null,
      rerank: { value: null, note: 'not reranked' },
    });
    expect(kept.rows.find((r) => r.user_id === B)).toMatchObject({
      key: 'k1',
      rerank: { value: 5 },
    });
    const asked = await tdb.pool.query<{ user_id: string }>(
      'SELECT user_id FROM profiles WHERE match_requested_at IS NOT NULL',
    );
    expect(asked.rows).toEqual([{ user_id: A }]);
    const body = res.json<{ answer: string; stopped: string[] }>();
    expect(body.answer).toBe('declined');
    expect(body.stopped).toEqual([...AI_DISCLOSURE.without]);
    expect(await me(A)).toMatchObject({
      aiAllowed: false,
      aiConsent: { ask: false, answer: 'declined' },
    });
    const rows = await audit();
    expect(rows.map((r) => [r.action, r.reason])).toEqual([
      ['ai_consent.grant', 'client_ios'],
      ['ai_consent.withdraw', 'client_web'],
    ]);
  });

  it('records a decline as its own audit action and still does not ask again (AC 4)', async () => {
    const res = await call(B, 'PUT', '/v1/ai-consent', {
      answer: 'declined',
      version: AI_CONSENT_VERSION,
      client: 'android',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await me(B)).toMatchObject({ aiAllowed: false, aiConsent: { ask: false } });
    const last = (await audit()).at(-1);
    expect(last).toMatchObject({
      action: 'ai_consent.decline',
      reason: 'client_android',
      user_id: B,
    });
  });

  it('needs a session and a CSRF token', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/ai-consent' })).statusCode).toBe(401);
    const noCsrf = await app.inject({
      method: 'PUT',
      url: '/v1/ai-consent',
      headers: { 'x-test-user': A },
      payload: { answer: 'granted', version: AI_CONSENT_VERSION, client: 'web' },
    });
    expect(noCsrf.statusCode).toBe(403);
  });
});
