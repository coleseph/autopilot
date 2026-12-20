/**
 * One autocannon pass over the hot routes (T-729). GET only; never signs in.
 *
 * Each connection is one signed-in user at a fixed request rate, so the run models many real users
 * (the per-user rate limit of 300 requests a minute stays in force) and the latencies are those of
 * steady load, not of a saturated process. Scale with more users, not a higher rate.
 */
import autocannon from 'autocannon';
import { HOT_ROUTES, type HotRoute, type RouteResult } from './budgets';

export interface LoadUser {
  readonly cookie: string;
  readonly profileId: string;
}

export interface MeasureOptions {
  readonly seconds: number;
  /** Requests per second for each user; 4 keeps one user under the 300 a minute limit. */
  readonly ratePerUser: number;
}

export async function measureRoute(
  base: string,
  users: readonly LoadUser[],
  route: HotRoute,
  opts: MeasureOptions,
): Promise<RouteResult> {
  let next = 0;
  const instance = autocannon({
    url: base,
    connections: users.length,
    duration: opts.seconds,
    connectionRate: opts.ratePerUser,
    setupClient: (client) => {
      const user = users[next++ % users.length];
      if (user === undefined) return;
      client.setRequests([
        {
          method: route.method,
          path: route.path.replace(':profileId', user.profileId),
          headers: { cookie: user.cookie },
        },
      ]);
    },
  });
  const result = await instance;
  return {
    id: route.id,
    requests: result.requests.total,
    non2xx: result.non2xx + result.errors + result.timeouts,
    p50Ms: result.latency.p50,
    // autocannon reports p97.5, not p95: judging on it is slightly stricter than the budget says.
    p95Ms: result.latency.p97_5,
  };
}

export async function measureAll(
  base: string,
  users: readonly LoadUser[],
  opts: MeasureOptions,
): Promise<RouteResult[]> {
  const results: RouteResult[] = [];
  for (const route of HOT_ROUTES) results.push(await measureRoute(base, users, route, opts));
  return results;
}
