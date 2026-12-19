/**
 * Approval and execution over the database (T-607). Each call runs in the user's own
 * transaction, re-checks the kill switch, and writes its audit event in the same transaction.
 * Execution never sends anything itself: it hands the approved draft back to the user's client
 * as a mailto link or text to copy. Other channels need their own consent and are refused.
 */
import {
  approvalCounts,
  endAgentRun,
  getAgentAction,
  insertAgentRun,
  insertPendingAction,
  markActionApproved,
  markActionExecuted,
  markActionRejected,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import {
  ApproveRequest,
  cooldownStart,
  decideApproval,
  weekStart,
  type ApprovalDenial,
} from './approval.js';
import { draftTarget, type DraftSpec } from './drafts.js';
import type { KillSwitch } from './kill-switch.js';
import type { RunStore } from './runner.js';
import { ENABLED_CHANNELS, type AgentType, type Channel } from './types.js';

export interface AgentServiceDeps {
  readonly db: DataAccess;
  readonly killSwitch: KillSwitch;
  /**
   * Has this recipient opted out? Called inside the approval transaction with the draft's target
   * address (T-604: `createContactSuppression`). Left out, nothing is treated as suppressed, so
   * every deployment that sends to recipients must set it (wired with the outreach API).
   */
  readonly recipientSuppressed?: (tx: Tx, email: string) => Promise<boolean>;
  readonly now?: () => Date;
}

export function createDbRunStore(deps: AgentServiceDeps): RunStore {
  const now = deps.now ?? (() => new Date());
  return {
    createRun: (userId, agentType, budget, requestKey) =>
      deps.db.withUserTx(userId, async (tx) => {
        const run = await insertAgentRun(tx, {
          userId,
          agentType,
          budget: { ...budget },
          startedAt: now(),
          requestKey,
        });
        return { runId: run.id, existing: run.existing };
      }),
    createPendingAction: (userId, runId, draft: DraftSpec) =>
      deps.db.withUserTx(userId, (tx) =>
        insertPendingAction(tx, {
          userId,
          runId,
          kind: draft.kind,
          target: draftTarget(draft),
          draft: {
            channel: draft.channel,
            recipientName: draft.recipientName,
            recipientEmail: draft.recipientEmail,
            subject: draft.subject,
            body: draft.body,
            factIds: draft.factIds,
          },
        }),
      ),
    endRun: (userId, runId, status, killedBy) =>
      deps.db.withUserTx(userId, async (tx) => {
        const ended = await endAgentRun(tx, runId, {
          status,
          endedAt: now(),
          ...(killedBy ? { killedBy } : {}),
        });
        if (ended && status === 'killed') {
          await writeAudit(tx, {
            userId,
            actor: 'system:agents.runner',
            action: 'agent.kill_switch',
            target: { type: 'agent_run', id: runId },
            reason: 'policy',
          });
        }
      }),
  };
}

export interface Session {
  readonly id: string;
  readonly authTime: Date;
}

export type ApproveResult =
  { ok: true } | { ok: false; reason: ApprovalDenial | 'not_found' | 'invalid_request' };

export async function approveAction(
  deps: AgentServiceDeps,
  userId: string,
  session: Session,
  request: unknown,
): Promise<ApproveResult> {
  const parsed = ApproveRequest.safeParse(request);
  if (!parsed.success) return { ok: false, reason: 'invalid_request' };
  const { actionId } = parsed.data;
  const now = (deps.now ?? (() => new Date()))();
  return deps.db.withUserTx(userId, async (tx) => {
    const action = await getAgentAction(tx, actionId);
    if (!action) return { ok: false, reason: 'not_found' } as const;
    const agentType = action.agentType as AgentType;
    const killed = await deps.killSwitch.isKilled(agentType, tx);
    const counts = await approvalCounts(tx, {
      userId,
      sessionId: session.id,
      agentType,
      weekStart: weekStart(now),
      target: action.target,
      cooldownStart: cooldownStart(now),
    });
    const suppressed =
      action.target !== null && deps.recipientSuppressed
        ? await deps.recipientSuppressed(tx, action.target)
        : false;
    const decision = decideApproval({
      now,
      session,
      killed,
      suppressed,
      ...counts,
      action: {
        status: action.status as never,
        createdAt: action.createdAt,
        target: action.target,
        agentType,
        runStatus: action.runStatus,
      },
    });
    if (!decision.ok) return decision;
    if (!(await markActionApproved(tx, actionId, { sessionId: session.id, now }))) {
      return { ok: false, reason: 'not_pending' } as const;
    }
    await writeAudit(tx, {
      userId,
      actor: `user:${userId}`,
      action: 'agent.action.approve',
      target: { type: 'agent_action', id: actionId },
      reason: 'user_request',
    });
    return { ok: true } as const;
  });
}

export async function rejectAction(
  deps: AgentServiceDeps,
  userId: string,
  request: unknown,
): Promise<boolean> {
  const parsed = ApproveRequest.safeParse(request);
  if (!parsed.success) return false;
  return deps.db.withUserTx(userId, async (tx) => {
    if (!(await markActionRejected(tx, parsed.data.actionId))) return false;
    await writeAudit(tx, {
      userId,
      actor: `user:${userId}`,
      action: 'agent.action.reject',
      target: { type: 'agent_action', id: parsed.data.actionId },
      reason: 'user_request',
    });
    return true;
  });
}

export type Handoff = { channel: 'mailto'; url: string } | { channel: 'copy'; text: string };

export type ExecuteResult =
  | { ok: true; handoff: Handoff }
  | { ok: false; reason: 'not_found' | 'not_approved' | 'kill_switch' | 'channel_not_enabled' };

export function mailtoUrl(to: string, subject: string | null, body: string): string {
  const params = new URLSearchParams();
  if (subject) params.set('subject', subject);
  params.set('body', body);
  // URLSearchParams encodes spaces as '+', which mail clients show literally.
  return `mailto:${encodeURIComponent(to)}?${params.toString().replaceAll('+', '%20')}`;
}

/** Hands an approved action to the user's client and marks it executed. */
export async function executeAction(
  deps: AgentServiceDeps,
  userId: string,
  request: unknown,
): Promise<ExecuteResult> {
  const parsed = ApproveRequest.safeParse(request);
  if (!parsed.success) return { ok: false, reason: 'not_found' };
  const now = (deps.now ?? (() => new Date()))();
  return deps.db.withUserTx(userId, async (tx): Promise<ExecuteResult> => {
    const action = await getAgentAction(tx, parsed.data.actionId);
    if (!action?.draft) return { ok: false, reason: 'not_found' };
    if (action.status !== 'approved') return { ok: false, reason: 'not_approved' };
    if (await deps.killSwitch.isKilled(action.agentType as AgentType, tx))
      return { ok: false, reason: 'kill_switch' };
    const channel = action.draft.channel as Channel;
    if (!ENABLED_CHANNELS.has(channel)) return { ok: false, reason: 'channel_not_enabled' };
    const body = action.draft.body ?? '';
    const handoff: Handoff =
      channel === 'mailto' && action.draft.recipientEmail
        ? {
            channel: 'mailto',
            url: mailtoUrl(action.draft.recipientEmail, action.draft.subject, body),
          }
        : {
            channel: 'copy',
            text: action.draft.subject ? `${action.draft.subject}\n\n${body}` : body,
          };
    if (!(await markActionExecuted(tx, action.id, now)))
      return { ok: false, reason: 'not_approved' };
    await writeAudit(tx, {
      userId,
      actor: `user:${userId}`,
      action: 'agent.action.execute',
      target: { type: 'agent_action', id: action.id },
      reason: 'user_request',
    });
    return { ok: true, handoff };
  });
}
