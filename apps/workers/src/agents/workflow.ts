/**
 * `agent.run` (T-604 part 9b). Started only from the `workflow.agent_run` outbox row that the
 * user's own request writes (TM-INB-04); the outbox key is the workflow id, so a re-delivered row
 * never runs twice. A request older than `AGENT_RUN_MAX_AGE_MS` is refused (the user is no longer
 * waiting for it), and the kill switch is checked by the runner before and between steps. The
 * whole run is one step with no retries: a retry would start a second run, and drafts already
 * written stay pending for the user either way. A recovery after a crash mid-step starts the step
 * again; the run carries the request key, so that start finds the first run and is refused. Runs on the
 * general role, because the outreach crawl reads hostile pages (ADR-0026).
 */
import {
  createDbKillSwitch,
  createDbRunStore,
  outreachPlan,
  runAgent,
  type KillSwitch,
  type RunOutcome,
} from '@autopilot/agents';
import { agentRunKey, type DataAccess } from '@autopilot/db';
import { withSpan } from '@autopilot/observability';
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import { startsWorkflow } from '../workflows/dispatcher.js';
import { step } from '../workflows/steps.js';
import { createOutreachRunDeps, type OutreachRunConfig } from './outreach.js';

/** A queued request older than this is not run. */
export const AGENT_RUN_MAX_AGE_MS = 60 * 60 * 1000;

export const AgentRunInput = z.object({
  userId: z.uuid(),
  agentType: z.enum(['outreach']),
  requestedAtMs: z.int().min(0),
});
export type AgentRunInput = z.infer<typeof AgentRunInput>;

export interface AgentRunDeps {
  readonly data: DataAccess;
  /** Defaults to the global switches in `feature_flags` (T-510 CO-8), read as the user. */
  readonly killSwitchFor?: (userId: string) => KillSwitch;
  /** Everything the outreach deps need except the data access, which is shared. */
  readonly outreach: Omit<OutreachRunConfig, 'data' | 'now'>;
  readonly now?: () => Date;
}

/** Counts and status only: no contact, page or draft text. */
export type AgentRunResult =
  | { readonly status: 'stale' }
  | {
      readonly status: RunOutcome['status'];
      readonly runId: string | null;
      readonly actions: number;
      readonly costMicros: number;
    };

export async function runAgentRequest(
  deps: AgentRunDeps,
  input: AgentRunInput,
): Promise<AgentRunResult> {
  const now = deps.now ?? (() => new Date());
  if (now().getTime() - input.requestedAtMs > AGENT_RUN_MAX_AGE_MS) {
    return { status: 'stale' };
  }
  const killSwitch = (deps.killSwitchFor ?? ((u) => createDbKillSwitch(deps.data, u)))(
    input.userId,
  );
  // A fresh deps value per run: its crawl budget belongs to this run only.
  const plan = outreachPlan({}, createOutreachRunDeps({ ...deps.outreach, data: deps.data, now }));
  const out = await runAgent(
    plan,
    // The web session was checked when the user asked (the API); the outbox carries no session id.
    {
      userId: input.userId,
      sessionId: 'user_request',
      // The workflow id: a recovered workflow finds its first run and does not draft again.
      requestKey: agentRunKey(input.userId, input.agentType, new Date(input.requestedAtMs)),
    },
    {
      store: createDbRunStore({ db: deps.data, killSwitch, now }),
      killSwitch,
      now,
    },
  );
  return {
    status: out.status,
    runId: out.runId,
    actions: out.actionIds.length,
    costMicros: out.costMicros,
  };
}

export function registerAgentRun(deps: AgentRunDeps): WorkflowDefinition<AgentRunInput> {
  return defineWorkflow('agent.run', AgentRunInput, (input) =>
    step(
      'run',
      () =>
        withSpan(
          'agent.run',
          async (span) => {
            const out = await runAgentRequest(deps, input);
            span.setAttribute('outcome', out.status);
            return out;
          },
          { agentType: input.agentType },
        ),
      { retry: false },
    ),
  );
}

/** Outbox handler for `workflow.agent_run`. */
export const agentRunHandler = (workflow: WorkflowDefinition<AgentRunInput>) =>
  startsWorkflow('workflow.agent_run', workflow, (p) => ({
    userId: p.userId,
    agentType: p.agentType,
    requestedAtMs: p.requestedAtMs,
  }));
