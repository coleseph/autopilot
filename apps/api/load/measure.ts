/**
 * One load pass over the hot routes (T-729). GET only; never signs in. A small open-loop driver on
 * Node's fetch, so no load-testing dependency enters the lockfile.
 *
 * Each connection is one signed-in user at a fixed request rate, so the run models many real users
 * (the per-user rate limit of 300 requests a minute stays in force) and the latencies are those of
 * steady load, not of a saturated process. Scale with more users, not a higher rate.
 */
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

/** Exact percentile (nearest rank) of an ascending-sorted list. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0;
}

/** One user: a request every 1/rate seconds on a fixed schedule (open loop), so a slow reply does not slow the offered load. */
async function driveUser(
  base: string,
  user: LoadUser,
  route: HotRoute,
  opts: MeasureOptions,
  sink: { latencies: number[]; bad: number },
): Promise<void> {
  const url = new URL(route.path.replace(':profileId', user.profileId), base);
  const gap = 1000 / opts.ratePerUser;
  const end = performance.now() + opts.seconds * 1000;
  const inflight: Promise<void>[] = [];
  for (let at = performance.now(); at < end; at += gap) {
    const wait = at - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    inflight.push(
      (async () => {
        const t0 = performance.now();
        try {
          const res = await fetch(url, {
            method: route.method,
            headers: { cookie: user.cookie },
          });
          await res.arrayBuffer();
          sink.latencies.push(performance.now() - t0);
          if (res.status < 200 || res.status >= 300) sink.bad += 1;
        } catch {
          sink.bad += 1;
        }
      })(),
    );
  }
  await Promise.all(inflight);
}

export async function measureRoute(
  base: string,
  users: readonly LoadUser[],
  route: HotRoute,
  opts: MeasureOptions,
): Promise<RouteResult> {
  const sink = { latencies: [] as number[], bad: 0 };
  await Promise.all(users.map((u) => driveUser(base, u, route, opts, sink)));
  const sorted = [...sink.latencies].sort((a, b) => a - b);
  return {
    id: route.id,
    requests: sorted.length + sink.bad,
    non2xx: sink.bad,
    p50Ms: Math.round(percentile(sorted, 50) * 10) / 10,
    p95Ms: Math.round(percentile(sorted, 95) * 10) / 10,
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
