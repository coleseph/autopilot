/**
 * Budgets (TM-LLM-04): a per-user daily cost budget and a per-route global daily budget.
 * Both are checked against the call's worst-case cost before the model is called, and both
 * fail closed: if spend cannot be read, the call is refused.
 */
import { ROUTING_TABLE, type RouteName, type RouteShare } from './routing.js';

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

/**
 * A user's daily limits per share, in micro-dollars (T-980 D2). Without the port, `userDailyMicros`
 * holds for both shares, so every test and tool keeps its behaviour.
 */
export interface UserLimits {
  readonly peopleMicros: number;
  readonly backgroundMicros: number;
}

export interface UserLimitsPort {
  /** Throws when the plan cannot be read; the gateway then refuses the call (budget_unavailable). */
  forUser(userId: string): Promise<UserLimits>;
}

/** The share a route spends from (T-980 D1). */
export function routeShare(route: RouteName): RouteShare {
  return ROUTING_TABLE[route].share;
}

/** The user limit that applies to a call of `route`. */
export function userLimitFor(limits: UserLimits, share: RouteShare): number {
  return share === 'people' ? limits.peopleMicros : limits.backgroundMicros;
}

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

/** What a call asks the budget store to hold before the model is called (T-712). */
export interface BudgetRequest {
  /** null for a shared, user-less call (all-S0 routes only). */
  readonly userId: string | null;
  readonly route: RouteName;
  readonly worstMicros: number;
  readonly userLimitMicros: number;
  readonly routeLimitMicros: number;
  /** Whose share the hold counts against (T-980). Absent: `people`, as before. */
  readonly share?: RouteShare;
  /** The limit of the pot of that share; null or absent: no pot. */
  readonly potLimitMicros?: number | null;
  readonly at: Date;
  /**
   * A batch hold (T-713 part 3): shared, user-less, expires after `BATCH_HOLD_HOURS` instead of
   * 15 minutes, and counts against `MAX_OPEN_BATCH_HOLDS` per route so it can never take the
   * headroom the synchronous path needs.
   */
  readonly batch?: boolean;
}

/** A batch ends or expires within 24 h; the hold outlives that by an hour and is clamped at 26 h. */
export const BATCH_HOLD_HOURS = 25;
export const MAX_OPEN_BATCH_HOLDS = 2;

export interface BudgetHold {
  readonly id: string;
  readonly userId: string | null;
}

export type BudgetDecision =
  | {
      readonly ok: true;
      readonly hold: BudgetHold;
      /** How full the route and the pot are with this hold counted, in permille (T-980 D6). */
      readonly routePermille?: number;
      readonly potPermille?: number | null;
    }
  | { readonly ok: false; readonly denied: 'user' | 'route' | 'batches' | 'pot' };

/**
 * Atomic budgets (T-712): `reserve` counts settled spend plus every open hold and, only if the
 * worst case fits under both limits, takes a hold in the same step, so concurrent calls can never
 * overspend together. `settle` replaces the hold with the real cost; `release` drops it (the call
 * spent nothing). Each runs in its own short step; none is ever held across the model call.
 * Any failure throws, and the gateway fails closed.
 */
export interface BudgetStore {
  reserve(req: BudgetRequest): Promise<BudgetDecision>;
  settle(hold: BudgetHold, actualMicros: number): Promise<void>;
  release(hold: BudgetHold): Promise<void>;
}

/**
 * In-process budget store, for tests and single-process dev. Reservations are serialised in this
 * process; a deployment with more than one process must use the database store
 * (`createDbBudget`). User spend is read through `userSpent` (the ledger by default), route spend
 * from `routeSpend`.
 */
export function createMemoryBudget(opts: {
  readonly userSpent: (userId: string, since: Date) => Promise<number>;
  readonly routeSpend?: RouteSpendCounter;
}): BudgetStore {
  const routeSpend = opts.routeSpend ?? createMemoryRouteSpend();
  const holds = new Map<
    string,
    { userId: string | null; route: RouteName; worst: number; at: Date; batch: boolean }
  >();
  let chain: Promise<unknown> = Promise.resolve();
  let next = 0;
  const openFor = (pick: (h: { userId: string | null; route: RouteName }) => boolean) =>
    [...holds.values()].filter(pick).reduce((sum, h) => sum + h.worst, 0);

  const decide = async (req: BudgetRequest): Promise<BudgetDecision> => {
    const since = utcDayStart(req.at);
    if (req.batch === true) {
      if (req.userId !== null) throw new Error('a batch hold is shared and has no user');
      const open = [...holds.values()].filter((h) => h.batch && h.route === req.route).length;
      if (open >= MAX_OPEN_BATCH_HOLDS) return { ok: false, denied: 'batches' };
    }
    if (req.userId !== null) {
      const { userId } = req;
      const spent = (await opts.userSpent(userId, since)) + openFor((h) => h.userId === userId);
      if (spent + req.worstMicros > req.userLimitMicros) return { ok: false, denied: 'user' };
    }
    const routeSpent =
      (await routeSpend.spentSince(req.route, since)) + openFor((h) => h.route === req.route);
    if (routeSpent + req.worstMicros > req.routeLimitMicros) return { ok: false, denied: 'route' };
    next += 1;
    const id = `mem-${next}`;
    holds.set(id, {
      userId: req.userId,
      route: req.route,
      worst: req.worstMicros,
      at: req.at,
      batch: req.batch === true,
    });
    return { ok: true, hold: { id, userId: req.userId } };
  };

  return {
    reserve(req) {
      const result = chain.then(() => decide(req));
      chain = result.catch(() => undefined);
      return result;
    },
    async settle(hold, actualMicros) {
      const h = holds.get(hold.id);
      if (h === undefined) return;
      holds.delete(hold.id);
      if (actualMicros > 0) await routeSpend.add(h.route, actualMicros, h.at);
    },
    release(hold) {
      holds.delete(hold.id);
      return Promise.resolve();
    },
  };
}
