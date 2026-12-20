/**
 * Hot API routes and their p95 budgets for the load baseline (T-729). The nightly job runs each
 * route against the seeded dataset and fails when a budget is exceeded; the numbers below are
 * starting budgets, to be tightened from the first measured run (docs/runbooks/capacity.md).
 */
export interface HotRoute {
  readonly id: string;
  readonly method: 'GET';
  /** Path template; `:profileId` is filled from the seeded user's first profile. */
  readonly path: string;
  readonly p95BudgetMs: number;
  /** Maximum share of non-2xx answers, 0 to 1. */
  readonly maxErrorRate: number;
}

/**
 * `/v1/auth/me` is left out on purpose: its contract allows 10 requests a minute per user, so a
 * steady-load run cannot drive it. Not yet routes: an applications list and a GET fill-session. Add them here when they exist. */
export const HOT_ROUTES: readonly HotRoute[] = [
  {
    id: 'queue.list',
    method: 'GET',
    path: '/v1/profiles/:profileId/queue',
    p95BudgetMs: 150,
    maxErrorRate: 0,
  },
  { id: 'needs_you.list', method: 'GET', path: '/v1/needs-you', p95BudgetMs: 100, maxErrorRate: 0 },
  {
    id: 'interviews.list',
    method: 'GET',
    path: '/v1/interviews',
    p95BudgetMs: 100,
    maxErrorRate: 0,
  },
  { id: 'profiles.list', method: 'GET', path: '/v1/profiles', p95BudgetMs: 100, maxErrorRate: 0 },
];

export interface RouteResult {
  readonly id: string;
  readonly requests: number;
  readonly non2xx: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
}

export interface Verdict {
  readonly id: string;
  readonly ok: boolean;
  readonly reasons: readonly string[];
}

/** Checks one measured route against its budget; a route with no requests always fails. */
export function judge(route: HotRoute, r: RouteResult): Verdict {
  const reasons: string[] = [];
  if (r.requests === 0) reasons.push('no requests were completed');
  if (r.p95Ms > route.p95BudgetMs)
    reasons.push(`p95 ${r.p95Ms.toFixed(1)} ms is over the ${route.p95BudgetMs} ms budget`);
  const errorRate = r.requests === 0 ? 1 : r.non2xx / r.requests;
  if (errorRate > route.maxErrorRate)
    reasons.push(
      `error rate ${(errorRate * 100).toFixed(2)}% is over ${route.maxErrorRate * 100}%`,
    );
  return { id: route.id, ok: reasons.length === 0, reasons };
}

/** Every route in the table must have a result, and a result with no route is a mistake. */
export function judgeAll(
  routes: readonly HotRoute[],
  results: readonly RouteResult[],
): { ok: boolean; verdicts: Verdict[] } {
  const byId = new Map(results.map((r) => [r.id, r]));
  const verdicts = routes.map((route) => {
    const r = byId.get(route.id);
    return r === undefined
      ? { id: route.id, ok: false, reasons: ['no result for this route'] }
      : judge(route, r);
  });
  for (const r of results)
    if (!routes.some((route) => route.id === r.id))
      verdicts.push({ id: r.id, ok: false, reasons: ['result for a route not in the table'] });
  return { ok: verdicts.every((v) => v.ok), verdicts };
}
