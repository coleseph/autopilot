/**
 * Agent actions API service (T-604 part 9c). A thin, deterministic wrapper over the T-607 service
 * in `@autopilot/agents`: it maps denial reasons to API errors and shapes the list view. The pending
 * view never carries the full recipient address (only `maskEmail`); it appears solely in the
 * `mailto:` handoff from execute (AB-14). No call here sends anything.
 */
import {
  executeAction,
  approveAction,
  rejectAction,
  PENDING_TTL_MS,
  type AgentServiceDeps,
} from '@autopilot/agents';
import { AppError, type AgentActionView } from '@autopilot/contracts';
import { agentActionOwned, listAgentActions, maskEmail, type Tx } from '@autopilot/db';
import type { UserTx } from '../deps';
import type { AgentsApiService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

type Code = 'conflict' | 'forbidden' | 'step_up_required' | 'not_found';
const CODES: Record<string, Code> = {
  step_up_required: 'step_up_required',
  not_pending: 'conflict',
  not_approved: 'conflict',
  run_not_active: 'conflict',
  expired: 'conflict',
  channel_not_enabled: 'conflict',
  kill_switch: 'forbidden',
  suppressed: 'forbidden',
  weekly_cap: 'forbidden',
  recipient_cooldown: 'forbidden',
  not_found: 'not_found',
  invalid_request: 'not_found',
};

/** The denial reason travels in `details[0].code` so the web app can explain it. */
export function denied(reason: string): AppError {
  return new AppError(CODES[reason] ?? 'conflict', 'The action cannot be taken.', [
    { path: '', code: reason },
  ]);
}

const AGENT_TYPES = new Set(['follow_up', 'outreach', 'content', 'portfolio']);

export function createAgentsApiService(deps: AgentServiceDeps): AgentsApiService {
  return {
    owns: (tx, userId, actionId) => agentActionOwned(db(tx), userId, actionId),
    async list(tx, userId, page) {
      const rows = await listAgentActions(db(tx), userId, page.limit + 1, page.offset);
      return rows.flatMap((r): AgentActionView[] =>
        AGENT_TYPES.has(r.agentType)
          ? [
              {
                id: r.id,
                agentType: r.agentType as AgentActionView['agentType'],
                kind: r.kind,
                status: r.status as AgentActionView['status'],
                createdAt: r.createdAt.toISOString(),
                expiresAt:
                  r.status === 'pending_approval'
                    ? new Date(r.createdAt.getTime() + PENDING_TTL_MS).toISOString()
                    : null,
                channel: r.channel as AgentActionView['channel'],
                recipientName: r.recipientName,
                recipientEmailMasked: r.recipientEmail ? maskEmail(r.recipientEmail) : null,
                subject: r.subject,
                body: r.body,
              },
            ]
          : [],
      );
    },
    async approve(userId, session, actionId) {
      const out = await approveAction(deps, userId, session, { actionId });
      if (!out.ok) throw denied(out.reason);
    },
    async reject(userId, actionId) {
      if (!(await rejectAction(deps, userId, { actionId }))) throw denied('not_pending');
    },
    async execute(userId, actionId) {
      const out = await executeAction(deps, userId, { actionId });
      if (!out.ok) throw denied(out.reason);
      return out.handoff;
    },
  };
}
