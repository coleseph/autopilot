/**
 * T-604 9c agent actions API on real Postgres (design section 9, test 11): the pending view masks
 * the recipient; approve needs a fresh step-up for the first approval of a session; execute returns
 * the mailto handoff and nothing is sent; other users get 404; each decision is audited.
 */
import { runAgent, createDbRunStore, type AgentStep, type KillSwitch } from '@autopilot/agents';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createAgentsApiService } from './service';

const A = randomUUID();
const B = randomUUID();
const FACT = '00000000-0000-4000-8000-0000000000aa';
const draft = (to: string): AgentStep => ({
  name: 'draft',
  run: () =>
    Promise.resolve({
      costMicros: 100,
      drafts: [
        {
          kind: 'email',
          channel: 'mailto',
          recipientName: 'Sam',
          recipientEmail: to,
          subject: 'Thank you',
          body: 'Thanks for the conversation today.',
          factIds: [FACT],
        },
      ],
    }),
});

type View = { id: string; status: string; recipientEmailMasked: string | null; body: string };

describe.skipIf(DATABASE_URL === undefined)('T-604 agent actions API (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let killed = false;
  const killSwitch: KillSwitch = { isKilled: () => Promise.resolve(killed) };

  const call = (user: string, method: string, url: string, authAgeSec = 30) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1', 'x-auth-age': String(authAgeSec) },
    });
  const seed = async (user: string, to: string): Promise<string> => {
    const out = await runAgent(
      { agentType: 'follow_up', steps: [draft(to)] },
      { userId: user, sessionId: 's-1' },
      { store: createDbRunStore({ db: data, killSwitch }), killSwitch },
    );
    return out.actionIds[0] ?? '';
  };
  const audits = async (action: string) =>
    (await tdb.pool.query('SELECT 1 FROM audit_events WHERE action = $1', [action])).rowCount;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'app');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    app = await buildApp(
      testDeps({
        db,
        agents: createAgentsApiService({ db: data, killSwitch }),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string' && typeof h['x-test-pairing'] === 'string'
                ? {
                    // A phone (T-906): authTime is set only while it holds a step-up grant.
                    userId: h['x-test-user'],
                    audience: 'mobile' as const,
                    pairingId: h['x-test-pairing'],
                    authTime: Math.floor(Date.now() / 1000) - Number(h['x-auth-age'] ?? 30),
                  }
                : typeof h['x-test-user'] === 'string'
                  ? {
                      userId: h['x-test-user'],
                      audience: 'web' as const,
                      csrfToken: 'csrf-1',
                      ...(h['x-no-sid'] ? {} : { sid: 'sess-web-1' }),
                      authTime: Math.floor(Date.now() / 1000) - Number(h['x-auth-age'] ?? 30),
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

  it('test 11: the pending view masks the email; approved then execute gives the mailto link', async () => {
    const id = await seed(A, 'sam@acme.test');
    const list = await call(A, 'GET', '/v1/agents/actions');
    expect(list.statusCode, list.body).toBe(200);
    const [item] = list.json<{ items: View[] }>().items;
    expect(item).toMatchObject({
      id,
      status: 'pending_approval',
      recipientEmailMasked: 's•••@acme.test',
    });
    expect(list.body).not.toContain('sam@acme.test');

    // Not approved yet: execute is refused and nothing is handed over.
    expect((await call(A, 'POST', `/v1/agents/actions/${id}/execute`)).statusCode).toBe(409);

    const ok = await call(A, 'POST', `/v1/agents/actions/${id}/approve`);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toEqual({ id, status: 'approved' });
    // A second approve of the same action conflicts.
    expect((await call(A, 'POST', `/v1/agents/actions/${id}/approve`)).statusCode).toBe(409);

    const ex = await call(A, 'POST', `/v1/agents/actions/${id}/execute`);
    expect(ex.statusCode, ex.body).toBe(200);
    const { handoff } = ex.json<{ handoff: { channel: string; url: string } }>();
    expect(handoff.channel).toBe('mailto');
    expect(handoff.url.startsWith('mailto:sam%40acme.test?')).toBe(true);
    expect(await audits('agent.action.approve')).toBe(1);
    expect(await audits('agent.action.execute')).toBe(1);
  });

  it('the first approval of a session needs a fresh step-up, and the denial says why', async () => {
    const id = await seed(B, 'lee@beta.test');
    const res = await call(B, 'POST', `/v1/agents/actions/${id}/approve`, 3600);
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { details?: { code: string }[] } }>().error.details?.[0]?.code).toBe(
      'step_up_required',
    );
    const pending = (await call(B, 'GET', '/v1/agents/actions')).json<{ items: View[] }>().items;
    expect(pending.find((x) => x.id === id)?.status).toBe('pending_approval');
  });

  it('an approve without a session id fails closed with step_up_required', async () => {
    const id = await seed(A, 'ana@eps.test');
    const res = await app.inject({
      method: 'POST',
      url: `/v1/agents/actions/${id}/approve`,
      headers: { 'x-test-user': A, 'x-csrf-token': 'csrf-1', 'x-no-sid': '1' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { details?: { code: string }[] } }>().error.details?.[0]?.code).toBe(
      'step_up_required',
    );
  });

  it('T-906: from a phone the first-approval step-up is bound to its pairing, so pairing A does not vouch for B', async () => {
    const [pairA, pairB] = [randomUUID(), randomUUID()];
    const fromPhone = (pairing: string, id: string, authAgeSec: number) =>
      app.inject({
        method: 'POST',
        url: `/v1/agents/actions/${id}/approve`,
        headers: { 'x-test-user': A, 'x-test-pairing': pairing, 'x-auth-age': String(authAgeSec) },
      });
    const first = await seed(A, 'jo@zeta.test');
    const second = await seed(A, 'max@eta.test');
    // Pairing A, with a fresh grant, approves its first action.
    expect((await fromPhone(pairA, first, 30)).statusCode).toBe(200);
    // Pairing B has no fresh grant: A's approval does not count for it.
    const b = await fromPhone(pairB, second, 3600);
    expect(b.statusCode).toBe(403);
    expect(b.json<{ error: { details?: { code: string }[] } }>().error.details?.[0]?.code).toBe(
      'step_up_required',
    );
    // Pairing A already approved in its own session, so a later approval needs no new grant.
    expect((await fromPhone(pairA, second, 3600)).statusCode).toBe(200);
    const bound = await tdb.pool.query<{ s: string }>(
      'SELECT approved_session_id AS s FROM agent_actions WHERE id = ANY($1::uuid[])',
      [[first, second]],
    );
    expect(bound.rows.map((r) => r.s)).toEqual([`pair:${pairA}`, `pair:${pairA}`]);
  });

  it('reject works once, and another user gets 404 on every id route', async () => {
    const id = await seed(A, 'kim@gamma.test');
    for (const verb of ['approve', 'reject', 'execute'])
      expect((await call(B, 'POST', `/v1/agents/actions/${id}/${verb}`)).statusCode).toBe(404);
    expect((await call(A, 'POST', `/v1/agents/actions/${id}/reject`)).statusCode).toBe(200);
    expect((await call(A, 'POST', `/v1/agents/actions/${id}/reject`)).statusCode).toBe(409);
    expect(await audits('agent.action.reject')).toBe(1);
  });

  it('the kill switch refuses approval', async () => {
    const id = await seed(A, 'pat@delta.test');
    killed = true;
    try {
      const res = await call(A, 'POST', `/v1/agents/actions/${id}/approve`);
      expect(res.statusCode).toBe(403);
      expect(res.json<{ error: { details?: { code: string }[] } }>().error.details?.[0]?.code).toBe(
        'kill_switch',
      );
    } finally {
      killed = false;
    }
  });
});
