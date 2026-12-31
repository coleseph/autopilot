/** The route and pot limits a call is held against (T-980 D4, D5), shared by calls, batches and pacing. */
import { routeLimit, routeShare, type BudgetLimits } from './budget.js';
import type { ActiveUsersPort } from './active-users.js';
import type { Runtime } from './gateway-runtime.js';
import { potFor, routeLimitWithUsers, type PotLimits } from './pots.js';
import type { RouteName } from './routing.js';

export interface RouteLimitValues {
  readonly routeLimitMicros: number;
  /** The limit of the route's pot; null when there are no pots. */
  readonly potLimitMicros: number | null;
}

export function createRouteLimits(opts: {
  readonly limits: BudgetLimits;
  readonly pots: PotLimits | undefined;
  readonly activeUsers: ActiveUsersPort | undefined;
}): (route: RouteName) => Promise<RouteLimitValues> {
  return async (route) => {
    if (opts.pots === undefined)
      return { routeLimitMicros: routeLimit(opts.limits, route), potLimitMicros: null };
    const active = opts.activeUsers === undefined ? 0 : await opts.activeUsers.current();
    return {
      routeLimitMicros: routeLimitWithUsers(opts.limits, route, active, opts.pots),
      potLimitMicros: potFor(opts.pots, routeShare(route)),
    };
  };
}

export function limitsForRoute(rt: Runtime, route: RouteName): Promise<RouteLimitValues> {
  return createRouteLimits(rt)(route);
}
