/**
 * Wording and checks for the Agents screen (T-724). Pure, so the page and its tests share them.
 */
import type { AgentActionView, AgentDenial } from '@autopilot/contracts';
import type { FailureReason } from './support-api.js';

const DENIALS = [
  'kill_switch',
  'suppressed',
  'not_pending',
  'run_not_active',
  'expired',
  'step_up_required',
  'weekly_cap',
  'recipient_cooldown',
  'not_approved',
  'channel_not_enabled',
] as const satisfies readonly AgentDenial[];

export const isAgentDenial = (v: string): v is AgentDenial =>
  (DENIALS as readonly string[]).includes(v);

/** Why the API refused, in plain words. A closed set: no server text is shown. */
export const DENIAL_TEXT: Readonly<Record<AgentDenial, string>> = {
  kill_switch: 'Agents are switched off for now, so nothing can be approved or handed over.',
  suppressed: 'This person asked not to be contacted, so the draft cannot go ahead.',
  not_pending: 'This draft was already decided.',
  run_not_active: 'The run that wrote this draft has ended, so it can no longer be approved.',
  expired: 'This draft expired before it was approved.',
  step_up_required: 'Confirm it is you first, then try again.',
  weekly_cap: 'You have reached this week’s limit for agent messages. It resets next week.',
  recipient_cooldown: 'You contacted this person recently. Wait a little before another message.',
  not_approved: 'Approve the draft first.',
  channel_not_enabled: 'That way of sending is not turned on.',
};

export const AGENTS_FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  signed_out: 'You have been signed out. Sign in again to continue.',
  step_up_required: 'Confirm it is you first, then try again.',
  enroll_factor: 'Set up an authenticator app first. It is needed to approve a draft.',
  limit_reached: 'Too many attempts. Wait a minute and try again.',
  invalid: 'That did not look right. Try again.',
  not_found: 'That draft is no longer available.',
  unavailable: 'Agents are not available right now. Try again in a minute.',
};

export const AGENTS_NOTICES = {
  approved: 'Approved. Nothing was sent: use “Get my message” when you are ready.',
  rejected: 'Rejected. The draft was discarded.',
} as const;
export type AgentsNotice = keyof typeof AGENTS_NOTICES;
export const isAgentsNotice = (v: string | undefined): v is AgentsNotice =>
  v !== undefined && Object.hasOwn(AGENTS_NOTICES, v);

export const AGENT_LABEL: Readonly<Record<AgentActionView['agentType'], string>> = {
  follow_up: 'Follow-up',
  outreach: 'Outreach',
  content: 'Content',
  portfolio: 'Portfolio',
};

export const STATUS_TEXT: Readonly<Record<AgentActionView['status'], string>> = {
  pending_approval: 'Waiting for you',
  approved: 'Approved',
  rejected: 'Rejected',
  executed: 'Handed over',
  expired: 'Expired',
};

export interface AgentGroups {
  readonly pending: readonly AgentActionView[];
  readonly approved: readonly AgentActionView[];
  readonly history: readonly AgentActionView[];
}

/** Drafts waiting on the visitor, drafts approved but not yet handed over, and everything decided. */
export function groupActions(actions: readonly AgentActionView[], now: Date): AgentGroups {
  const live = (a: AgentActionView) =>
    a.status === 'pending_approval' && (a.expiresAt === null || new Date(a.expiresAt) > now);
  return {
    pending: actions.filter(live),
    approved: actions.filter((a) => a.status === 'approved'),
    history: actions.filter((a) => a.status !== 'approved' && !live(a)),
  };
}

const MAILTO = /^mailto:[^\s]*$/i;

/** The hand-off link, only if it is a plain `mailto:` URL. */
export const isMailto = (url: string): boolean => MAILTO.test(url);

export type StepUpAction = 'approve';
export const asStepUp = (v: string | undefined): StepUpAction | undefined =>
  v === 'approve' ? v : undefined;

/** What the hand-off form shows after "Get my message". The link never goes into a URL. */
export type HandoffState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'mailto'; readonly url: string }
  | { readonly kind: 'copy'; readonly text: string }
  | { readonly kind: 'error'; readonly message: string };
