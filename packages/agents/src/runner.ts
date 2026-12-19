/**
 * Agent runner (T-607, doc 04 section 13). Executes a plan as steps. A step can think (model work
 * through the gateway, reporting its cost) and return drafts; it gets no handle that performs an
 * external effect. Each draft becomes a pending agent_action. Before every step the runner
 * re-reads the kill switch and checks the run budget, so a kill halts runs already in flight.
 *
 * Runs start only from a user's own request (`UserStart`): scheduled jobs and email-derived
 * signals may suggest a run in the UI, never start one (TM-INB-04).
 */
import type { KillSwitch } from './kill-switch.js';
import { DraftSpec } from './drafts.js';
import { DEFAULT_BUDGETS, type AgentType, type RunBudget, type RunStatus } from './types.js';

export interface UserStart {
  readonly userId: string;
  /** The authenticated web session that asked for the run. */
  readonly sessionId: string;
  /**
   * The user request's outbox key. A second start with the same key (a workflow recovered after a
   * crash mid-run) does not run again: it ends the first run as failed and is refused.
   */
  readonly requestKey?: string;
}

export interface StepContext {
  readonly userId: string;
  readonly runId: string;
  readonly stepIndex: number;
}

export interface StepResult {
  /** Model spend of this step in micro-dollars, as the gateway's LlmResult reports it. */
  readonly costMicros: number;
  readonly drafts?: readonly unknown[];
}

export interface AgentStep {
  readonly name: string;
  run(ctx: StepContext): Promise<StepResult>;
}

export interface AgentPlan {
  readonly agentType: AgentType;
  readonly steps: readonly AgentStep[];
  /** Lower than the default only. */
  readonly budget?: Partial<RunBudget>;
}

export interface CreatedRun {
  readonly runId: string;
  /** A run with this request key already existed; it was returned, not created. */
  readonly existing: boolean;
}

export interface RunStore {
  createRun(
    userId: string,
    agentType: AgentType,
    budget: RunBudget,
    requestKey?: string,
  ): Promise<CreatedRun>;
  createPendingAction(userId: string, runId: string, draft: DraftSpec): Promise<string>;
  endRun(
    userId: string,
    runId: string,
    status: Exclude<RunStatus, 'running'>,
    killedBy?: string,
  ): Promise<void>;
}

export interface RunnerDeps {
  readonly store: RunStore;
  readonly killSwitch: KillSwitch;
  readonly now?: () => Date;
}

export interface RunOutcome {
  readonly runId: string | null;
  readonly status: Exclude<RunStatus, 'running'> | 'refused';
  readonly actionIds: readonly string[];
  readonly costMicros: number;
  readonly detail?: string;
}

function effectiveBudget(plan: AgentPlan): RunBudget {
  const base = DEFAULT_BUDGETS[plan.agentType];
  const over = plan.budget ?? {};
  return {
    maxSteps: Math.min(base.maxSteps, over.maxSteps ?? base.maxSteps),
    maxCostMicros: Math.min(base.maxCostMicros, over.maxCostMicros ?? base.maxCostMicros),
    maxActions: Math.min(base.maxActions, over.maxActions ?? base.maxActions),
  };
}

interface Progress {
  cost: number;
  actions: string[];
}

type StepVerdict =
  { stop: false } | { stop: true; status: Exclude<RunStatus, 'running'>; detail: string };

async function runStep(
  deps: RunnerDeps,
  start: UserStart,
  runId: string,
  step: AgentStep,
  index: number,
  budget: RunBudget,
  p: Progress,
): Promise<StepVerdict> {
  const result = await step.run({ userId: start.userId, runId, stepIndex: index });
  p.cost += Math.max(0, result.costMicros);
  for (const raw of result.drafts ?? []) {
    if (p.actions.length >= budget.maxActions) {
      return { stop: true, status: 'budget_exhausted', detail: 'action budget' };
    }
    const draft = DraftSpec.parse(raw);
    p.actions.push(await deps.store.createPendingAction(start.userId, runId, draft));
  }
  if (p.cost > budget.maxCostMicros)
    return { stop: true, status: 'budget_exhausted', detail: 'cost budget' };
  return { stop: false };
}

export async function runAgent(
  plan: AgentPlan,
  start: UserStart,
  deps: RunnerDeps,
): Promise<RunOutcome> {
  if (await deps.killSwitch.isKilled(plan.agentType)) {
    return { runId: null, status: 'refused', actionIds: [], costMicros: 0, detail: 'kill_switch' };
  }
  const budget = effectiveBudget(plan);
  const created = await deps.store.createRun(
    start.userId,
    plan.agentType,
    budget,
    start.requestKey,
  );
  const runId = created.runId;
  if (created.existing) {
    // The first start of this request was interrupted. Its drafts stay pending for the user;
    // running again would draft to the same people twice. A no-op if that run already ended.
    await deps.store.endRun(start.userId, runId, 'failed');
    return { runId, status: 'refused', actionIds: [], costMicros: 0, detail: 'already_started' };
  }
  const p: Progress = { cost: 0, actions: [] };
  const finish = async (
    status: Exclude<RunStatus, 'running'>,
    detail?: string,
    killedBy?: string,
  ) => {
    await deps.store.endRun(start.userId, runId, status, killedBy);
    return {
      runId,
      status,
      actionIds: p.actions,
      costMicros: p.cost,
      ...(detail ? { detail } : {}),
    };
  };

  for (const [index, step] of plan.steps.entries()) {
    if (await deps.killSwitch.isKilled(plan.agentType))
      return finish('killed', 'kill_switch', 'kill_switch');
    if (index >= budget.maxSteps) return finish('budget_exhausted', 'step budget');
    let verdict: StepVerdict;
    try {
      verdict = await runStep(deps, start, runId, step, index, budget, p);
    } catch {
      return finish('failed', `step ${step.name} failed`);
    }
    if (verdict.stop) return finish(verdict.status, verdict.detail);
  }
  return finish('completed');
}
