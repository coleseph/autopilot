/**
 * What is left today on each paced enrichment route (T-980): the route's day limit and, when the
 * gateway holds calls against a pot, the pot's. The tightest route bounds the claim in pass.ts.
 */
import { routeBudgetRemaining, type DataAccess, type Tx } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import type { RouteName } from '@autopilot/llm-gateway';

/** The limits as the gateway holds calls against them. Absent: the route's base, no pot. */
export type RouteLimitsFn = (route: RouteName) => Promise<{
  readonly routeLimitMicros: number;
  readonly potLimitMicros: number | null;
}>;

function shared<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'llm_ledger_shared', reason, trace: currentOrigin() }, fn);
}

export async function remainingByRoute(
  deps: { readonly data: DataAccess; readonly pacing: { readonly routeLimits?: RouteLimitsFn } },
  routes: readonly string[],
  baseLimit: (route: string) => number,
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const route of routes) {
    const lim =
      deps.pacing.routeLimits === undefined
        ? { routeLimitMicros: baseLimit(route), potLimitMicros: undefined }
        : await deps.pacing.routeLimits(route as RouteName);
    out[route] = await shared(deps.data, `read the remaining budget of ${route}`, (tx) =>
      routeBudgetRemaining(tx, {
        route,
        routeLimitMicros: lim.routeLimitMicros,
        ...(lim.potLimitMicros === undefined || lim.potLimitMicros === null
          ? {}
          : { potLimitMicros: lim.potLimitMicros }),
      }),
    );
  }
  return out;
}
