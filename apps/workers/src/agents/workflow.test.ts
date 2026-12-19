/** T-604 part 9b: a stale request never runs; a killed agent type never starts a run. */
import type { DataAccess } from '@autopilot/db';
import type { Gateway } from '@autopilot/llm-gateway';
import { describe, expect, it, vi } from 'vitest';
import { AGENT_RUN_MAX_AGE_MS, AgentRunInput, runAgentRequest } from './workflow.js';

const now = new Date('2026-12-19T12:00:00Z');
const withUserTx = vi.fn(() => Promise.reject(new Error('must not touch the database')));
const deps = (killed: boolean) => ({
  data: { withUserTx } as unknown as DataAccess,
  killSwitchFor: () => ({ isKilled: () => Promise.resolve(killed) }),
  outreach: {
    gateway: {} as Gateway,
    contactKeys: [{ version: 1, key: Buffer.from('k'.repeat(32)) }],
    userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
    optOutUrl: 'https://app.example/optout',
  },
  now: () => now,
});
const input = (ageMs: number): AgentRunInput => ({
  userId: '00000000-0000-4000-8000-000000000001',
  agentType: 'outreach',
  requestedAtMs: now.getTime() - ageMs,
});

describe('runAgentRequest', () => {
  it('refuses a request older than the limit without reading anything', async () => {
    expect(await runAgentRequest(deps(false), input(AGENT_RUN_MAX_AGE_MS + 1))).toEqual({
      status: 'stale',
    });
    expect(withUserTx).not.toHaveBeenCalled();
  });

  it('a killed agent type is refused before a run is created', async () => {
    expect(await runAgentRequest(deps(true), input(1_000))).toEqual({
      status: 'refused',
      runId: null,
      actions: 0,
      costMicros: 0,
    });
    expect(withUserTx).not.toHaveBeenCalled();
  });

  it('the input accepts only the known agent types and ids', () => {
    expect(AgentRunInput.safeParse({ ...input(0), agentType: 'followup' }).success).toBe(false);
    expect(AgentRunInput.safeParse({ ...input(0), userId: 'x' }).success).toBe(false);
  });
});
