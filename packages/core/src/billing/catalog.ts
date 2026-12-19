/**
 * Plan catalog (T-508, docs/design/T-508.md section 6). The numbers are placeholders that D-20 /
 * ADR-0018 tune from the COGS report; any change to a plan's numbers bumps `version`.
 * Plans may only lower the hard ceilings in ../profiles/limits.ts, never raise them.
 */
export const PLAN_KEYS = ['free', 'pro'] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

export interface PlanLimits {
  readonly dailyCap: number;
  readonly weeklyCap: number;
  readonly voiceMinutesMonth: number;
  readonly agentDraftsWeek: number;
}

export const PLAN_CATALOG = {
  version: 1,
  plans: {
    free: { dailyCap: 3, weeklyCap: 10, voiceMinutesMonth: 20, agentDraftsWeek: 3 },
    pro: { dailyCap: 25, weeklyCap: 100, voiceMinutesMonth: 300, agentDraftsWeek: 20 },
  },
  /** Stripe Price lookup keys we sell. Any other key maps to free (fail closed). */
  priceLookupKeys: { autopilot_pro_monthly: 'pro' },
} as const satisfies {
  version: number;
  plans: Record<PlanKey, PlanLimits>;
  priceLookupKeys: Record<string, PlanKey>;
};

export const DEFAULT_PLAN: PlanKey = 'free';

export function planForLookupKey(key: string | null | undefined): PlanKey | null {
  if (key === null || key === undefined) return null;
  const map: Readonly<Record<string, PlanKey>> = PLAN_CATALOG.priceLookupKeys;
  return Object.hasOwn(map, key) ? (map[key] ?? null) : null;
}
