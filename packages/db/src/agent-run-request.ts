/**
 * The user asks for an agent run (T-604 part 9b). Runs start only from the user's own request
 * (TM-INB-04): this queues a `workflow.agent_run` outbox row in the request transaction and writes
 * the `agent.run.request` audit event beside it. At most one request per agent type per user per
 * UTC day (the outbox key), and none while a run of that type is still running.
 */
import { and, eq, gte } from 'drizzle-orm';
import { enqueueOutbox } from './outbox.js';
import { agentRuns, auditEvents } from './schema/index.js';
import type { Tx } from './tx.js';

export type AgentRunType = 'outreach';

/** A run still `running` after this long is treated as abandoned and no longer blocks a new one. */
export const AGENT_RUN_STALE_MS = 60 * 60 * 1000;

export type AgentRunRequestResult = 'queued' | 'busy' | 'daily_limit';

export interface AgentRunRequest {
  readonly agentType: AgentRunType;
  readonly now: Date;
  readonly trace?: { traceparent: string; tracestate?: string | undefined } | undefined;
  /** The request's trace id, for the audit row. */
  readonly traceId?: string | undefined;
}

/** The outbox key and workflow id: one per agent type, user and UTC day. */
export function agentRunKey(userId: string, agentType: AgentRunType, now: Date): string {
  return `agent_run:${agentType}:${userId}:${now.toISOString().slice(0, 10)}`;
}

export async function requestAgentRun(
  tx: Tx,
  userId: string,
  req: AgentRunRequest,
): Promise<AgentRunRequestResult> {
  const running = await tx
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.userId, userId),
        eq(agentRuns.agentType, req.agentType),
        eq(agentRuns.status, 'running'),
        gte(agentRuns.startedAt, new Date(req.now.getTime() - AGENT_RUN_STALE_MS)),
      ),
    )
    .limit(1);
  if (running.length > 0) return 'busy';
  const key = agentRunKey(userId, req.agentType, req.now);
  const inserted = await enqueueOutbox(tx, {
    userId,
    topic: 'workflow.agent_run',
    payload: {
      userId,
      agentType: req.agentType,
      requestedAtMs: req.now.getTime(),
      ...(req.trace ? { trace: req.trace } : {}),
    },
    idempotencyKey: key,
  });
  if (!inserted) return 'daily_limit';
  await tx.insert(auditEvents).values({
    userId,
    actor: `user:${userId}`,
    action: 'agent.run.request',
    targetType: 'agent_run',
    // The workflow id the run will carry; the run row does not exist yet.
    targetId: key,
    reason: 'user_request',
    traceId: req.traceId ?? null,
  });
  return 'queued';
}
