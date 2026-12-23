/**
 * Wording for Settings > Billing (T-723). Pure, so the page and its tests share it.
 */
import type { BillingView } from '@autopilot/contracts';
import type { FailureReason } from './support-api.js';

export const BILLING_FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  signed_out: 'You have been signed out. Sign in again to continue.',
  step_up_required: 'Confirm it is you first, then try again.',
  enroll_factor:
    'Set up an authenticator app first. It is needed to confirm changes to payment details.',
  limit_reached:
    'You already have a paid plan, or there were too many attempts. Refresh the page and check.',
  invalid: 'That did not look right. Try again.',
  not_found: 'There is no subscription to manage yet.',
  unavailable: 'Billing is not available right now. Try again in a minute.',
};

export const PLAN_LABEL = { free: 'Free', pro: 'Pro' } as const;

export interface LimitRow {
  readonly label: string;
  readonly value: string;
}

const n = (v: number, unit: string): string => `${String(v)} ${unit}`;

/** The limits the plan grants, in the order the page lists them. */
export function limitRows(view: BillingView): LimitRow[] {
  const e = view.entitlements;
  return [
    { label: 'Applications a day', value: String(e.dailyCap) },
    { label: 'Applications a week', value: String(e.weeklyCap) },
    { label: 'Voice practice a month', value: n(e.voiceMinutesMonth, 'minutes') },
    { label: 'Agent drafts a week', value: String(e.agentDraftsWeek) },
  ];
}

const STATUS_TEXT: Readonly<Record<string, string>> = {
  active: 'Active',
  trialing: 'In trial',
  past_due: 'Payment failed',
  unpaid: 'Payment failed',
  canceled: 'Canceled',
  incomplete: 'Waiting for payment',
  incomplete_expired: 'Expired',
  paused: 'Paused',
};
export const statusLabel = (status: string): string => STATUS_TEXT[status] ?? 'See billing portal';

/** True when the subscription needs the user's attention (a failed payment). */
export const needsAttention = (status: string): boolean =>
  status === 'past_due' || status === 'unpaid';

/** One sentence about the subscription's end, for the page and its tests. */
export function periodSentence(view: BillingView): string | null {
  const sub = view.subscription;
  if (sub === null || sub.periodEnd === null) return null;
  const date = new Date(sub.periodEnd).toUTCString();
  return sub.cancelAtPeriodEnd
    ? `Your plan ends on ${date} and will not renew.`
    : `Your plan renews on ${date}.`;
}

/** A Stripe URL the page may send the browser to; anything else is refused. */
export function isStripeUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && /^(checkout|billing)\.stripe\.com$/.test(u.hostname);
  } catch {
    return false;
  }
}

export const BILLING_STEP_UP_ACTIONS = ['portal'] as const;
export const asBillingStepUp = (v: string | undefined): 'portal' | undefined =>
  BILLING_STEP_UP_ACTIONS.find((a) => a === v);
