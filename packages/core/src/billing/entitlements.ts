/**
 * Entitlements from verified Stripe subscription state (T-508 section 5.4). Pure; the billing
 * worker calls it with state it fetched from Stripe itself, never with request or webhook input.
 * Anything unexpected yields the free plan (fail closed).
 */
import { HARD_DAILY_CEILING, HARD_WEEKLY_CEILING } from '../profiles/limits.js';
import { DEFAULT_PLAN, PLAN_CATALOG, planForLookupKey, type PlanKey } from './catalog.js';

/** Days a past_due subscription keeps its plan after its period ends. */
export const PAST_DUE_GRACE_DAYS = 3;

export const STRIPE_SUBSCRIPTION_STATUSES = [
  'incomplete',
  'incomplete_expired',
  'trialing',
  'active',
  'past_due',
  'canceled',
  'unpaid',
  'paused',
] as const;
export type StripeSubscriptionStatus = (typeof STRIPE_SUBSCRIPTION_STATUSES)[number];

export interface SubscriptionState {
  readonly stripeSubscriptionId: string;
  readonly status: string;
  readonly priceLookupKey: string | null;
  readonly periodEnd: Date | null;
  readonly blockedReason: string | null;
}

export interface Entitlements {
  readonly planKey: PlanKey;
  readonly catalogVersion: number;
  readonly dailyCap: number;
  readonly weeklyCap: number;
  readonly voiceMinutesMonth: number;
  readonly agentDraftsWeek: number;
  /** The subscription that grants the plan; null for free. */
  readonly stripeSubscriptionId: string | null;
}

const RANK: Readonly<Record<PlanKey, number>> = { free: 0, pro: 1 };

export function planEntitlements(
  planKey: PlanKey,
  subscriptionId: string | null = null,
): Entitlements {
  const p = PLAN_CATALOG.plans[planKey];
  return {
    planKey,
    catalogVersion: PLAN_CATALOG.version,
    dailyCap: Math.min(p.dailyCap, HARD_DAILY_CEILING),
    weeklyCap: Math.min(p.weeklyCap, HARD_WEEKLY_CEILING),
    voiceMinutesMonth: p.voiceMinutesMonth,
    agentDraftsWeek: p.agentDraftsWeek,
    stripeSubscriptionId: planKey === DEFAULT_PLAN ? null : subscriptionId,
  };
}

export const FREE_ENTITLEMENTS: Entitlements = planEntitlements(DEFAULT_PLAN);

/** Whether this subscription grants its plan at `now`. */
export function grantsPlan(s: SubscriptionState, now: Date): boolean {
  if (s.blockedReason !== null) return false;
  if (s.status === 'active' || s.status === 'trialing') return true;
  if (s.status === 'past_due' && s.periodEnd !== null) {
    return now.getTime() <= s.periodEnd.getTime() + PAST_DUE_GRACE_DAYS * 86_400_000;
  }
  return false;
}

/** The best plan any granting subscription gives; free when none does. Ties go to the lowest id. */
export function entitlementsFor(states: readonly SubscriptionState[], now: Date): Entitlements {
  let best: { plan: PlanKey; id: string } | null = null;
  for (const s of states) {
    if (!grantsPlan(s, now)) continue;
    const plan = planForLookupKey(s.priceLookupKey);
    if (plan === null) continue;
    if (
      best === null ||
      RANK[plan] > RANK[best.plan] ||
      (RANK[plan] === RANK[best.plan] && s.stripeSubscriptionId < best.id)
    )
      best = { plan, id: s.stripeSubscriptionId };
  }
  return best === null ? FREE_ENTITLEMENTS : planEntitlements(best.plan, best.id);
}
