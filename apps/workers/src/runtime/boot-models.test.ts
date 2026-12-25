/** T-713: the worker gateway reserves from the database budget, not a per-process one. */
import { extractRequirements } from '@autopilot/llm-gateway';
import { describe, expect, it as vitestIt, vi } from 'vitest';
import { devEnv } from './__fixtures__/env.js';
import { buildModels, workerContext, type WorkerCtx } from './boot-context.js';
import { loadWorkerConfig } from './config.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe('worker model gateway (T-712 / T-713)', () => {
  it('takes every shared hold from the database budget in the llm_ledger_shared scope', async () => {
    const ctx: WorkerCtx = workerContext(loadWorkerConfig(devEnv('general')), 'general', {});
    const reasons: string[] = [];
    const withSystemTx = vi.fn((opts: { scope: string; reason: string }) => {
      reasons.push(`${opts.scope}: ${opts.reason}`);
      return Promise.reject(new Error('stop here'));
    });
    const probe = { ...ctx, data: { withSystemTx, withUserTx: vi.fn() } } as unknown as WorkerCtx;
    const { gateway } = buildModels(probe);
    await gateway
      .run(extractRequirements, { userId: null }, { title: 'Engineer', description: 'Build.' })
      .catch(() => undefined);
    expect(reasons).toContain(
      'llm_ledger_shared: budget hold for shared route extractRequirements',
    );
    await ctx.data.close();
  });
});
