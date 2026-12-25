/**
 * T-607 end to end on Postgres: AC 1 (no action executes without approval, including by direct
 * SQL), AC 2 (the kill switch halts a run in flight), S1 (no bulk approve, step-up on the first
 * approval per session) and S2 (an action cannot exist without a user-started running run).
 */
import { randomUUID } from 'node:crypto';
import { markActionApproved, markActionExecuted, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import type { KillSwitch } from './kill-switch.js';
import { runAgent, type AgentStep } from './runner.js';
import { approveAction, createDbRunStore, executeAction, rejectAction } from './service.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const FACT = '00000000-0000-4000-8000-0000000000aa';
const email = (to: string) => ({
  kind: 'email',
  channel: 'mailto',
  recipientName: 'Sam',
  recipientEmail: to,
  subject: 'Thank you',
  body: 'Thanks for the conversation today.',
  factIds: [FACT],
});
const draftStep = (...to: string[]): AgentStep => ({
  name: 'draft',
  run: () => Promise.resolve({ costMicros: 100, drafts: to.map(email) }),
});

describe.skipIf(DATABASE_URL === undefined)('agent runner and guardrails (Postgres)', () => {
  let tdb: TestDatabase;
  let db: DataAccess;
  let api: DataAccess;
  let killed = false;
  const killSwitch: KillSwitch = { isKilled: () => Promise.resolve(killed) };
  const user = randomUUID();
  const other = randomUUID();
  const now = new Date();
  const fresh = { id: 'sess-1', authTime: new Date(now.getTime() - 60_000) };
  const deps = () => ({ db, killSwitch, now: () => now });
  // Approval is the API's act (the app login); the workers cannot do it (agent_actions trigger).
  const apiDeps = () => ({ ...deps(), db: api });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    db = await loginDataAccess(tdb, 'worker', { max: 3 });
    api = await loginDataAccess(tdb, 'app', { max: 3 });
    for (const [i, id] of [user, other].entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${i}`,
        `${i}@x.test`,
      ]);
    }
  });

  afterAll(async () => {
    await db.close();
    await api.close();
    await tdb.drop();
  });

  const run = (steps: AgentStep[], agentType: 'follow_up' | 'outreach' = 'follow_up') =>
    runAgent(
      { agentType, steps },
      { userId: user, sessionId: fresh.id },
      { store: createDbRunStore(deps()), killSwitch },
    );

  it('nothing executes without approval, through the service or by direct SQL', async () => {
    const out = await run([draftStep('a@acme.test')]);
    expect(out.status).toBe('completed');
    const [id] = out.actionIds;
    expect(await executeAction(deps(), user, { actionId: id })).toEqual({
      ok: false,
      reason: 'not_approved',
    });
    for (const stmt of [
      "UPDATE agent_actions SET status = 'executed', executed_at = now() WHERE id = $1",
      "UPDATE agent_actions SET status = 'executed', executed_at = now(), approved_at = now(), approved_session_id = 'x' WHERE id = $1",
      'UPDATE agent_actions SET approved_at = now() WHERE id = $1',
    ]) {
      await expect(tdb.pool.query(stmt, [id])).rejects.toThrow(/agent_actions/);
    }
    await expect(
      tdb.pool.query(
        "INSERT INTO agent_actions (user_id, run_id, kind, status, approved_at, approved_session_id) VALUES ($1, $2, 'email', 'approved', now(), 'x')",
        [user, out.runId],
      ),
    ).rejects.toThrow(/pending_approval/);
  });

  it('a suppressed recipient cannot be approved, and the check sees the draft target (T-604)', async () => {
    const out = await run([draftStep('Gone@Acme.test')]);
    const [id] = out.actionIds;
    const seen: string[] = [];
    const suppressing = {
      ...apiDeps(),
      recipientSuppressed: (_tx: unknown, email: string) => {
        seen.push(email);
        return Promise.resolve(true);
      },
    };
    expect(await approveAction(suppressing, user, fresh, { actionId: id })).toEqual({
      ok: false,
      reason: 'suppressed',
    });
    expect(seen).toEqual(['gone@acme.test']);
    // The opt-out lifted (or never made): the same draft approves.
    expect(await approveAction(apiDeps(), user, fresh, { actionId: id })).toEqual({ ok: true });
  });

  it('worker code cannot approve, even acting for the same user; it can still execute', async () => {
    const out = await run([draftStep('w1@acme.test')]);
    const [id] = out.actionIds;
    const approveAsWorker = db.withSystemTx(
      { scope: 'workflow_step', userId: user, reason: 'policy', trace: testTraceOrigin() },
      (tx) => markActionApproved(tx, id ?? '', { sessionId: 'forged', now }),
    );
    const err = await approveAsWorker.catch(
      (e: unknown) => e as { cause?: { code?: string; message?: string } },
    );
    expect(err).toMatchObject({ cause: { code: '42501' } });
    expect(await approveAction(apiDeps(), user, fresh, { actionId: id })).toEqual({ ok: true });
    const executed = await db.withSystemTx(
      { scope: 'workflow_step', userId: user, reason: 'policy', trace: testTraceOrigin() },
      (tx) => markActionExecuted(tx, id ?? '', now),
    );
    expect(executed).toBe(true);
  });

  it('an action needs a running run of the same user (email content cannot start one)', async () => {
    const out = await run([draftStep('b@acme.test')]);
    for (const [owner, runId] of [
      [user, null],
      [user, out.runId],
      [other, out.runId],
    ] as const) {
      await expect(
        tdb.pool.query(
          "INSERT INTO agent_actions (user_id, run_id, kind, status) VALUES ($1, $2, 'email', 'pending_approval')",
          [owner, runId],
        ),
      ).rejects.toThrow(/running run of the same user/);
    }
  });

  it('first approval in a session needs fresh MFA; then it approves, executes once and audits', async () => {
    const out = await run([draftStep('c@acme.test', 'd@acme.test')]);
    const [c, d] = out.actionIds;
    const stale = { id: 'sess-2', authTime: new Date(now.getTime() - 3_600_000) };
    expect(await approveAction(apiDeps(), user, stale, { actionId: c })).toEqual({
      ok: false,
      reason: 'step_up_required',
    });
    expect(
      await approveAction(apiDeps(), user, { ...stale, authTime: fresh.authTime }, { actionId: c }),
    ).toEqual({ ok: true });
    expect(await approveAction(apiDeps(), user, stale, { actionId: d })).toEqual({ ok: true });
    expect(await approveAction(apiDeps(), user, fresh, { actionIds: [c, d] })).toEqual({
      ok: false,
      reason: 'invalid_request',
    });
    expect(await approveAction(apiDeps(), user, fresh, { actionId: c })).toEqual({
      ok: false,
      reason: 'not_pending',
    });

    const ex = await executeAction(deps(), user, { actionId: c });
    expect(ex).toEqual({
      ok: true,
      handoff: {
        channel: 'mailto',
        url: expect.stringMatching(/^mailto:c%40acme\.test\?subject=Thank%20you&body=/) as unknown,
      },
    });
    expect(await executeAction(deps(), user, { actionId: c })).toEqual({
      ok: false,
      reason: 'not_approved',
    });
    expect(await executeAction(deps(), other, { actionId: d })).toEqual({
      ok: false,
      reason: 'not_found',
    });

    const { rows } = await tdb.pool.query<{ action: string; n: number }>(
      "SELECT action, count(*)::int AS n FROM audit_events WHERE user_id = $1 AND target_id = ANY($2) AND action LIKE 'agent.%' GROUP BY action ORDER BY action",
      [user, [c, d]],
    );
    expect(rows).toEqual([
      { action: 'agent.action.approve', n: 2 },
      { action: 'agent.action.execute', n: 1 },
    ]);
  });

  it('one message per recipient per 30 days, and rejects are audited', async () => {
    const out = await run([draftStep('c@acme.test', 'e@acme.test')]);
    const [again, e] = out.actionIds;
    expect(await approveAction(apiDeps(), user, fresh, { actionId: again })).toEqual({
      ok: false,
      reason: 'recipient_cooldown',
    });
    expect(await rejectAction(apiDeps(), user, { actionId: e })).toBe(true);
    expect(await rejectAction(apiDeps(), user, { actionId: e })).toBe(false);
  });

  it('the weekly cap counts approvals per agent type', async () => {
    const targets = Array.from({ length: 11 }, (_, i) => `cap${i}@acme.test`);
    const ids: string[] = [];
    for (let i = 0; i < targets.length; i += 5) {
      const out = await run([draftStep(...targets.slice(i, i + 5))], 'outreach');
      ids.push(...out.actionIds);
    }
    const results = [];
    for (const id of ids)
      results.push(await approveAction(apiDeps(), user, fresh, { actionId: id }));
    expect(results.filter((r) => r.ok)).toHaveLength(10);
    expect(results.at(-1)).toEqual({ ok: false, reason: 'weekly_cap' });
  });

  it('the kill switch halts a run in flight, expires its actions and blocks approval and execution', async () => {
    killed = false;
    const approvedEarlier = (await run([draftStep('k1@acme.test')])).actionIds[0];
    expect(await approveAction(apiDeps(), user, fresh, { actionId: approvedEarlier })).toEqual({
      ok: true,
    });

    const killStep: AgentStep = {
      name: 'kill',
      run: () => ((killed = true), Promise.resolve({ costMicros: 0 })),
    };
    const out = await run([draftStep('k2@acme.test'), killStep, draftStep('k3@acme.test')]);
    expect(out.status).toBe('killed');
    expect(out.actionIds).toHaveLength(1);
    const { rows } = await tdb.pool.query<{ status: string; killed_by: string }>(
      'SELECT status, killed_by FROM agent_runs WHERE id = $1',
      [out.runId],
    );
    expect(rows[0]).toEqual({ status: 'killed', killed_by: 'kill_switch' });
    const acts = await tdb.pool.query<{ status: string }>(
      'SELECT status FROM agent_actions WHERE run_id = $1',
      [out.runId],
    );
    expect(acts.rows.map((r) => r.status)).toEqual(['expired']);

    expect(
      await approveAction(apiDeps(), user, fresh, { actionId: out.actionIds[0] }),
    ).toMatchObject({
      ok: false,
    });
    expect(await executeAction(deps(), user, { actionId: approvedEarlier })).toEqual({
      ok: false,
      reason: 'kill_switch',
    });
    const refused = await run([draftStep('k4@acme.test')]);
    expect(refused.status).toBe('refused');
    killed = false;
  });
});
