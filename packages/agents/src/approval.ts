/**
 * Approval guard (T-607 AC 1, S1; AB-02, TM-AGT-01). Pure: the caller loads the facts in the
 * user's transaction and records the approval only when this returns ok. Approval takes exactly
 * one action id: there is no bulk approve anywhere in the API.
 */
import { z } from 'zod';
import {
  PENDING_TTL_MS,
  RECIPIENT_COOLDOWN_DAYS,
  STEP_UP_MAX_AGE_MS,
  WEEKLY_CAPS,
  type ActionStatus,
  type AgentType,
} from './types.js';

/** The only approval input: one action. An array or extra key is rejected (no bulk approve). */
export const ApproveRequest = z.strictObject({ actionId: z.uuid() });
export type ApproveRequest = z.infer<typeof ApproveRequest>;

export interface ApprovalFacts {
  readonly now: Date;
  readonly action: {
    readonly status: ActionStatus;
    readonly createdAt: Date;
    readonly target: string | null;
    readonly agentType: AgentType;
    readonly runStatus: string;
  };
  readonly session: { readonly id: string; readonly authTime: Date };
  readonly killed: boolean;
  /**
   * The recipient opted out (global suppression list, T-604 section 7). Checked again here because
   * an opt-out may arrive while a draft waits.
   */
  readonly suppressed: boolean;
  /** Approvals this user already made in this session. */
  readonly approvalsInSession: number;
  /** Actions of this agent type the user approved or executed in the last 7 days. */
  readonly approvedThisWeek: number;
  /** Whether this recipient got an approved or executed message in the cooldown window. */
  readonly recipientContactedRecently: boolean;
}

export type ApprovalDenial =
  | 'kill_switch'
  | 'suppressed'
  | 'not_pending'
  | 'run_not_active'
  | 'expired'
  | 'step_up_required'
  | 'weekly_cap'
  | 'recipient_cooldown';

export type ApprovalDecision = { ok: true } | { ok: false; reason: ApprovalDenial };

export function decideApproval(f: ApprovalFacts): ApprovalDecision {
  const deny = (reason: ApprovalDenial): ApprovalDecision => ({ ok: false, reason });
  if (f.killed) return deny('kill_switch');
  if (f.suppressed) return deny('suppressed');
  if (f.action.status !== 'pending_approval') return deny('not_pending');
  if (f.action.runStatus !== 'running' && f.action.runStatus !== 'completed') {
    return deny('run_not_active');
  }
  if (f.now.getTime() - f.action.createdAt.getTime() > PENDING_TTL_MS) return deny('expired');
  if (
    f.approvalsInSession === 0 &&
    f.now.getTime() - f.session.authTime.getTime() > STEP_UP_MAX_AGE_MS
  ) {
    return deny('step_up_required');
  }
  if (f.approvedThisWeek >= WEEKLY_CAPS[f.action.agentType]) return deny('weekly_cap');
  if (f.action.target !== null && f.recipientContactedRecently) return deny('recipient_cooldown');
  return { ok: true };
}

export function cooldownStart(now: Date): Date {
  return new Date(now.getTime() - RECIPIENT_COOLDOWN_DAYS * 86_400_000);
}

export function weekStart(now: Date): Date {
  return new Date(now.getTime() - 7 * 86_400_000);
}
