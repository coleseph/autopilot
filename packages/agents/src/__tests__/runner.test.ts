import { describe, expect, it } from 'vitest';
import { runAgent, type AgentStep, type RunStore } from '../runner.js';
import type { KillSwitch } from '../kill-switch.js';
import { createDbKillSwitch, createFlagKillSwitch } from '../kill-switch.js';
import { mailtoUrl } from '../service.js';
import { ACTION_TRANSITIONS, canTransition } from '../transitions.js';
import { draftTarget, DraftSpec } from '../drafts.js';

const FACT = '00000000-0000-4000-8000-0000000000aa';
const draft = (to = 'Recruiter@Acme.test') => ({
  kind: 'email',
  channel: 'mailto',
  recipientName: 'Sam',
  recipientEmail: to,
  subject: 'Thanks',
  body: 'Thank you for your time.',
  factIds: [FACT],
});

function memoryStore() {
  const ended: { status: string; killedBy?: string }[] = [];
  const actions: string[] = [];
  const store: RunStore = {
    createRun: () => Promise.resolve({ runId: 'run-1', existing: false }),
    createPendingAction: () => {
      actions.push(`a${actions.length + 1}`);
      return Promise.resolve(actions[actions.length - 1] ?? '');
    },
    endRun: (_u, _r, status, killedBy) => {
      ended.push({ status, ...(killedBy ? { killedBy } : {}) });
      return Promise.resolve();
    },
  };
  return { store, ended, actions };
}

const killable = () => {
  let killed = false;
  const ks: KillSwitch = { isKilled: () => Promise.resolve(killed) };
  return { ks, kill: () => (killed = true) };
};
const start = { userId: 'u1', sessionId: 's1' };
const step = (
  name: string,
  out: { costMicros: number; drafts?: unknown[] },
  before?: () => void,
): AgentStep => ({
  name,
  run: () => {
    before?.();
    return Promise.resolve(out);
  },
});

describe('agent runner', () => {
  it('a second start of the same request runs nothing and ends the first run (9d)', async () => {
    const { store, ended, actions } = memoryStore();
    const keys: (string | undefined)[] = [];
    const again: RunStore = {
      ...store,
      createRun: (_u, _t, _b, requestKey) => {
        keys.push(requestKey);
        return Promise.resolve({ runId: 'run-0', existing: true });
      },
    };
    let ran = false;
    const out = await runAgent(
      {
        agentType: 'outreach',
        steps: [step('s', { costMicros: 1, drafts: [draft()] }, () => (ran = true))],
      },
      { ...start, requestKey: 'agent_run:outreach:u1:2026-12-19' },
      { store: again, killSwitch: { isKilled: () => Promise.resolve(false) } },
    );
    expect(keys).toEqual(['agent_run:outreach:u1:2026-12-19']);
    expect(ran).toBe(false);
    expect(actions).toEqual([]);
    expect(ended).toEqual([{ status: 'failed' }]);
    expect(out).toEqual({
      runId: 'run-0',
      status: 'refused',
      actionIds: [],
      costMicros: 0,
      detail: 'already_started',
    });
  });

  it('turns drafts into pending actions and completes', async () => {
    const { store, ended, actions } = memoryStore();
    const out = await runAgent(
      {
        agentType: 'follow_up',
        steps: [
          step('think', { costMicros: 10 }),
          step('draft', { costMicros: 5, drafts: [draft()] }),
        ],
      },
      start,
      { store, killSwitch: killable().ks },
    );
    expect(out).toMatchObject({ status: 'completed', actionIds: ['a1'], costMicros: 15 });
    expect(actions).toHaveLength(1);
    expect(ended).toEqual([{ status: 'completed' }]);
  });

  it('refuses to start a killed agent type', async () => {
    const { store, ended } = memoryStore();
    const k = killable();
    k.kill();
    const out = await runAgent({ agentType: 'outreach', steps: [] }, start, {
      store,
      killSwitch: k.ks,
    });
    expect(out).toMatchObject({ runId: null, status: 'refused', detail: 'kill_switch' });
    expect(ended).toEqual([]);
  });

  it('a kill halts a run in flight before its next step', async () => {
    const { store, ended } = memoryStore();
    const k = killable();
    let third = false;
    const out = await runAgent(
      {
        agentType: 'outreach',
        steps: [
          step('one', { costMicros: 1, drafts: [draft()] }),
          step('two', { costMicros: 1 }, k.kill),
          { name: 'three', run: () => ((third = true), Promise.resolve({ costMicros: 1 })) },
        ],
      },
      start,
      { store, killSwitch: k.ks },
    );
    expect(out.status).toBe('killed');
    expect(third).toBe(false);
    expect(ended).toEqual([{ status: 'killed', killedBy: 'kill_switch' }]);
  });

  it.each([
    [
      'step budget',
      {
        agentType: 'follow_up' as const,
        budget: { maxSteps: 1 },
        steps: [step('a', { costMicros: 0 }), step('b', { costMicros: 0 })],
      },
    ],
    [
      'cost budget',
      {
        agentType: 'follow_up' as const,
        budget: { maxCostMicros: 10 },
        steps: [step('a', { costMicros: 11 })],
      },
    ],
    [
      'action budget',
      {
        agentType: 'follow_up' as const,
        budget: { maxActions: 1 },
        steps: [step('a', { costMicros: 0, drafts: [draft(), draft('b@x.test')] })],
      },
    ],
  ])('stops on the %s', async (detail, plan) => {
    const { store } = memoryStore();
    const out = await runAgent(plan, start, { store, killSwitch: killable().ks });
    expect(out).toMatchObject({ status: 'budget_exhausted', detail });
  });

  it('a plan cannot raise its budget above the default', async () => {
    const { store, actions } = memoryStore();
    const drafts = Array.from({ length: 10 }, (_, i) => draft(`p${i}@x.test`));
    const out = await runAgent(
      {
        agentType: 'portfolio',
        budget: { maxActions: 50 },
        steps: [step('a', { costMicros: 0, drafts })],
      },
      start,
      { store, killSwitch: killable().ks },
    );
    expect(out.status).toBe('budget_exhausted');
    expect(actions).toHaveLength(1);
  });

  it('a malformed draft or a throwing step fails the run without creating actions', async () => {
    for (const bad of [
      step('x', { costMicros: 0, drafts: [{ ...draft(), factIds: [] }] }),
      { name: 'boom', run: () => Promise.reject(new Error('x')) },
    ]) {
      const { store, actions } = memoryStore();
      const out = await runAgent({ agentType: 'content', steps: [bad] }, start, {
        store,
        killSwitch: killable().ks,
      });
      expect(out.status).toBe('failed');
      expect(actions).toHaveLength(0);
    }
  });
});

describe('kill switch', () => {
  const def = (value: boolean) => ({ key: 'agents.kill.outreach', defaultValue: value });
  it('reads the global definition only and fails closed', async () => {
    expect(
      await createFlagKillSwitch({ getDefinition: () => Promise.resolve(def(true)) }).isKilled(
        'outreach',
      ),
    ).toBe(true);
    expect(
      await createFlagKillSwitch({ getDefinition: () => Promise.resolve(def(false)) }).isKilled(
        'outreach',
      ),
    ).toBe(false);
    expect(
      await createFlagKillSwitch({ getDefinition: () => Promise.resolve(undefined) }).isKilled(
        'outreach',
      ),
    ).toBe(false);
    expect(
      await createFlagKillSwitch({
        getDefinition: () => Promise.reject(new Error('db down')),
      }).isKilled('outreach'),
    ).toBe(true);
  });
});

describe('global kill switches (T-510 CO-8)', () => {
  it('agents.kill.all kills every type; another type’s switch does not', async () => {
    const only = (key: string) =>
      createFlagKillSwitch({
        getDefinition: (k) => Promise.resolve(k === key ? { key, defaultValue: true } : undefined),
      });
    expect(await only('agents.kill.all').isKilled('outreach')).toBe(true);
    expect(await only('agents.kill.all').isKilled('content')).toBe(true);
    expect(await only('agents.kill.content').isKilled('outreach')).toBe(false);
  });

  it('the database switch fails closed', async () => {
    const data = { withUserTx: () => Promise.reject(new Error('db down')) };
    expect(await createDbKillSwitch(data, 'u').isKilled('outreach')).toBe(true);
  });
});

describe('drafts and handoff', () => {
  it('requires provenance and a recipient for email', () => {
    expect(DraftSpec.safeParse(draft()).success).toBe(true);
    expect(DraftSpec.safeParse({ ...draft(), factIds: [] }).success).toBe(false);
    expect(DraftSpec.safeParse({ ...draft(), recipientEmail: null }).success).toBe(false);
    expect(DraftSpec.safeParse({ ...draft(), extra: 1 }).success).toBe(false);
  });
  it('keys cooldown by lowercased recipient', () => {
    expect(draftTarget(DraftSpec.parse(draft()))).toBe('recruiter@acme.test');
  });
  it('builds a mailto link with %20 spaces', () => {
    expect(mailtoUrl('a@x.test', 'Hi there', 'Line one\nLine two')).toBe(
      'mailto:a%40x.test?subject=Hi%20there&body=Line%20one%0ALine%20two',
    );
  });
  it('transitions match the documented lifecycle', () => {
    expect(canTransition('pending_approval', 'executed')).toBe(false);
    expect(canTransition('approved', 'executed')).toBe(true);
    expect(ACTION_TRANSITIONS.executed).toEqual([]);
  });
});
