/**
 * Entitlements from Stripe subscription state (T-508, TM-BIL-02). Pure and fail closed: anything that
 * cannot be read as a paid, current, unblocked subscription to a known price is the free plan. The
 * input comes from a sync that re-read Stripe, never from a webhook payload or a request.
 */
import { HARD_DAILY_CEILING, HARD_WEEKLY_CEILING } from '../profiles/limits.js';
import { PLAN_CATALOG, planForLookupKey, type PlanKey, type PlanLimits } from './catalog.js';

/** A past_due subscription keeps its plan this long after the period ended, while Stripe retries the card. */
export const PAST_DUE_GRACE_MS = 3 * 86_400_000;

export interface SubscriptionState {
  /** Stripe's subscription status string, as fetched. */
  readonly stripeStatus: string;
  readonly priceLookupKey: string | null;
  readonly periodEnd: Date | null;
  /** Set when the duplicate-payment check refused this subscription. */
  readonly blocked: boolean;
}

export interface Entitlements extends PlanLimits {
  readonly planKey: PlanKey;
  readonly catalogVersion: number;
  readonly source: 'stripe' | 'free_default';
}

const RANK: Readonly<Record<PlanKey, number>> = { free: 0, pro: 1 };

export function freeEntitlements(): Entitlements {
  return limitsFor('free', 'free_default');
}

function limitsFor(plan: PlanKey, source: Entitlements['source']): Entitlements {
  const p = PLAN_CATALOG.plans[plan];
  return {
    planKey: plan,
    catalogVersion: PLAN_CATALOG.version,
    source,
    // Plans may only lower the hard ceilings.
    dailyCap: Math.min(p.dailyCap, HARD_DAILY_CEILING),
    weeklyCap: Math.min(p.weeklyCap, HARD_WEEKLY_CEILING),
    voiceMinutesMonth: p.voiceMinutesMonth,
    agentDraftsWeek: p.agentDraftsWeek,
  };
}

function isCurrent(s: SubscriptionState, now: Date): boolean {
  if (s.blocked) return false;
  if (s.stripeStatus === 'active' || s.stripeStatus === 'trialing') return true;
  if (s.stripeStatus === 'past_due')
    return s.periodEnd !== null && now.getTime() < s.periodEnd.getTime() + PAST_DUE_GRACE_MS;
  return false;
}

/** The best plan any current subscription buys; free when none does. */
export function entitlementsFor(subs: readonly SubscriptionState[], now: Date): Entitlements {
  let best: PlanKey = 'free';
  for (const s of subs) {
    if (!isCurrent(s, now)) continue;
    const plan = planForLookupKey(s.priceLookupKey);
    if (plan !== null && RANK[plan] > RANK[best]) best = plan;
  }
  return best === 'free' ? freeEntitlements() : limitsFor(best, 'stripe');
}

/** Lookup keys on current subscriptions that the catalog does not know: the sync alerts on these. */
export function unknownPriceKeys(subs: readonly SubscriptionState[], now: Date): string[] {
  return subs
    .filter((s) => isCurrent(s, now) && planForLookupKey(s.priceLookupKey) === null)
    .map((s) => s.priceLookupKey ?? '(none)');
}

/** The per-user hard ceilings a plan allows; pass to `capDecision` / `capAllowance`. */
export function capLimits(e: Pick<Entitlements, 'dailyCap' | 'weeklyCap'>): {
  hardDaily: number;
  hardWeekly: number;
} {
  return { hardDaily: e.dailyCap, hardWeekly: e.weeklyCap };
}
