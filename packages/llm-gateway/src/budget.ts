/**
 * Budgets (TM-LLM-04): a per-user daily cost budget and a per-route global daily budget.
 * Both are checked against the call's worst-case cost before the model is called, and both
 * fail closed: if spend cannot be read, the call is refused.
 */
import type { RouteName } from './routing.js';

export interface BudgetLimits {
  /** Per user per UTC day, micro-dollars. */
  readonly userDailyMicros: number;
  /** Per route per UTC day across all users, micro-dollars. */
  readonly routeDailyMicros: Readonly<Partial<Record<RouteName, number>>>;
  readonly defaultRouteDailyMicros: number;
}

/** Defaults: $1 per user per day; $50 per route per day. Tuned from real cost data (ADR-0018). */
export const DEFAULT_LIMITS: BudgetLimits = {
  userDailyMicros: 1_000_000,
  routeDailyMicros: {},
  defaultRouteDailyMicros: 50_000_000,
};

export function routeLimit(limits: BudgetLimits, route: RouteName): number {
  return limits.routeDailyMicros[route] ?? limits.defaultRouteDailyMicros;
}

export function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Global per-route spend. In-process by default; T-112 swaps in a shared store (Valkey). */
export interface RouteSpendCounter {
  spentSince(route: RouteName, since: Date): Promise<number>;
  add(route: RouteName, micros: number, at: Date): Promise<void>;
}

export function createMemoryRouteSpend(): RouteSpendCounter {
  const days = new Map<string, number>();
  const key = (route: string, at: Date) => `${route}:${utcDayStart(at).toISOString()}`;
  return {
    spentSince(route, since) {
      return Promise.resolve(days.get(key(route, since)) ?? 0);
    },
    add(route, micros, at) {
      const k = key(route, at);
      days.set(k, (days.get(k) ?? 0) + micros);
      return Promise.resolve();
    },
  };
}
