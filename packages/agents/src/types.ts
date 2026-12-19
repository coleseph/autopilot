/**
 * Agent framework vocabulary (T-607, doc 04 section 13, ADR-0015). Agents only draft: every
 * external effect is an agent_action that waits in pending_approval for the user's per-action
 * approval, and execution hands the approved draft to the user (mailto or copy) until a channel
 * with its own consent exists.
 */
export const AGENT_TYPES = ['follow_up', 'outreach', 'content', 'portfolio'] as const;
export type AgentType = (typeof AGENT_TYPES)[number];

/**
 * How an approved action leaves the product. mailto and copy are performed by the user's own
 * client; gmail_send (separate gmail.send consent) and linkedin_share (T-606) are not enabled.
 */
export const CHANNELS = ['mailto', 'copy', 'gmail_send', 'linkedin_share'] as const;
export type Channel = (typeof CHANNELS)[number];
export const ENABLED_CHANNELS: ReadonlySet<Channel> = new Set(['mailto', 'copy']);

export const ACTION_STATUSES = [
  'pending_approval',
  'approved',
  'rejected',
  'executed',
  'expired',
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const RUN_STATUSES = [
  'running',
  'completed',
  'killed',
  'budget_exhausted',
  'failed',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface RunBudget {
  /** Plan steps the runner may take. */
  readonly maxSteps: number;
  /** Model spend for the run, in micro-dollars (the gateway's unit). */
  readonly maxCostMicros: number;
  /** Pending actions the run may create. */
  readonly maxActions: number;
}

export const DEFAULT_BUDGETS: Readonly<Record<AgentType, RunBudget>> = {
  follow_up: { maxSteps: 12, maxCostMicros: 200_000, maxActions: 5 },
  outreach: { maxSteps: 20, maxCostMicros: 400_000, maxActions: 5 },
  content: { maxSteps: 12, maxCostMicros: 300_000, maxActions: 3 },
  portfolio: { maxSteps: 20, maxCostMicros: 400_000, maxActions: 1 },
};

/** Executed actions per user per rolling 7 days (AB-02). T-603..T-606 may lower, never raise. */
export const WEEKLY_CAPS: Readonly<Record<AgentType, number>> = {
  follow_up: 15,
  outreach: 10,
  content: 3,
  portfolio: 2,
};

/** One message per recipient per 30 days, across agents (AB-02). */
export const RECIPIENT_COOLDOWN_DAYS = 30;
/** The first approval in a session needs MFA this fresh (T-103 S3). */
export const STEP_UP_MAX_AGE_MS = 10 * 60_000;
/** A pending action not approved within this time expires. */
export const PENDING_TTL_MS = 7 * 86_400_000;
