/**
 * Plan catalog (T-508, docs/design/T-508.md section 6). Stripe says who has paid; this says what a plan
 * buys. The numbers are placeholders that D-20 lets us tune from the COGS report: changing any of them
 * bumps `CATALOG_VERSION` (a snapshot test fails until it does). Plans may only lower the hard
 * ceilings in `profiles/limits`.
 */
export const CATALOG_VERSION = 1;

export const PLAN_KEYS = ['free', 'pro'] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

export interface PlanLimits {
  readonly dailyCap: number;
  readonly weeklyCap: number;
  readonly voiceMinutesMonth: number;
  readonly agentDraftsWeek: number;
}

export const PLAN_CATALOG: {
  readonly version: number;
  readonly plans: Readonly<Record<PlanKey, PlanLimits>>;
  /** Stripe price lookup keys, never ids, so prices can change without a deploy. */
  readonly priceLookupKeys: Readonly<Record<string, PlanKey>>;
} = {
  version: CATALOG_VERSION,
  plans: {
    free: { dailyCap: 3, weeklyCap: 10, voiceMinutesMonth: 20, agentDraftsWeek: 3 },
    pro: { dailyCap: 25, weeklyCap: 100, voiceMinutesMonth: 300, agentDraftsWeek: 20 },
  },
  priceLookupKeys: { autopilot_pro_monthly: 'pro' },
};

/** Plan for a Stripe price lookup key; null for anything we do not sell. */
export function planForLookupKey(key: string | null): PlanKey | null {
  if (key === null) return null;
  return Object.hasOwn(PLAN_CATALOG.priceLookupKeys, key)
    ? (PLAN_CATALOG.priceLookupKeys[key] ?? null)
    : null;
}
