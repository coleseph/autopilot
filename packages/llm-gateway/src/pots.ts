/**
 * The day's model money (T-980 D4, D5): one absolute ceiling cut into pots that cannot borrow from
 * each other, and route limits that follow the number of active users under their pot. Every number
 * is an estimate until the first live run (ADR-0018), so each is a named constant here, not a figure
 * spread through the code.
 */
import { routeLimit, routeShare, type BudgetLimits } from './budget.js';
import { ROUTING_TABLE, type RouteName, type RouteShare } from './routing.js';

/** Config `LLM_DAILY_CEILING_USD` may not be above this. */
export const MAX_CEILING_USD = 1_000;

/** Parts of the ceiling per pot, in percent: people 70, background 24, visitors 6. */
export const POT_PERCENT = { people: 70, background: 24, visitors: 6 } as const;

export interface PotLimits {
  readonly peopleMicros: number;
  readonly backgroundMicros: number;
  /** The visitors' pot (T-863 D7); the gateway only reports it, the visitor chat spends it. */
  readonly visitorsMicros: number;
}

/** The three pots add up to at most the ceiling (each is cut down to a whole micro-dollar). */
export function potLimits(ceilingUsd: number): PotLimits {
  if (!Number.isFinite(ceilingUsd) || ceilingUsd <= 0 || ceilingUsd > MAX_CEILING_USD)
    throw new Error(`the daily ceiling must be above 0 and at most ${String(MAX_CEILING_USD)} USD`);
  const micros = Math.round(ceilingUsd * 1_000_000);
  const part = (pct: number) => Math.floor((micros * pct) / 100);
  return {
    peopleMicros: part(POT_PERCENT.people),
    backgroundMicros: part(POT_PERCENT.background),
    visitorsMicros: part(POT_PERCENT.visitors),
  };
}

export function potFor(limits: PotLimits, share: RouteShare): number {
  return share === 'people' ? limits.peopleMicros : limits.backgroundMicros;
}

/**
 * What one active user adds to a route's day, in micro-dollars: two to three times the expected
 * average of a day. Routes that read postings for everybody follow postings, not users: 0, only the
 * base. A route not listed that a user calls adds `DEFAULT_PER_ACTIVE_MICROS`.
 */
export const PER_ACTIVE_MICROS: Readonly<Partial<Record<RouteName, number>>> = {
  tailorResume: 100_000,
  coverLetter: 70_000,
  answerFreeText: 50_000,
  rerankMatches: 20_000,
  classifyEmail: 50_000,
  extractRequirements: 0,
  extractKnockouts: 0,
  extractJobFacts: 0,
  weeklyStrategyNarrative: 0,
  gradeRubric: 0,
};
export const DEFAULT_PER_ACTIVE_MICROS = 20_000;

/** min(base + perActive x activeUsers, the pot of the route's share). `base` is the route's own base. */
export function routeLimitWithUsers(
  limits: BudgetLimits,
  route: RouteName,
  activeUsers: number,
  pots: PotLimits,
): number {
  const n = Number.isFinite(activeUsers) && activeUsers > 0 ? Math.floor(activeUsers) : 0;
  const per = PER_ACTIVE_MICROS[route] ?? DEFAULT_PER_ACTIVE_MICROS;
  return Math.min(routeLimit(limits, route) + per * n, potFor(pots, routeShare(route)));
}

/** Names every route that the table above does not cover on purpose: a new route needs a decision. */
export const ROUTES_WITHOUT_PER_ACTIVE: readonly RouteName[] = (
  Object.keys(ROUTING_TABLE) as RouteName[]
).filter((r) => PER_ACTIVE_MICROS[r] === undefined);

/** How full a route or pot must be, in permille, before the gateway counts and logs it (D6). */
export const NEAR_LIMIT_PERMILLE = 700;
