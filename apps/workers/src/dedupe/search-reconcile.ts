/**
 * The safety net behind the search read model (T-961 D4): every ten minutes, refresh the rows a
 * writer missed. A repair above zero means some path is not calling the refresh.
 */
import { reconcileRoleSearch, type DataAccess, type Tx } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

export const SEARCH_RECONCILE_LIMIT = 500;

export async function runSearchReconcile(
  data: DataAccess,
  options: { limit?: number } = {},
): Promise<number> {
  const trace = currentOrigin();
  return data.withSystemTx(
    { scope: 'discovery', reason: 'reconcile job search rows', trace },
    (tx: Tx) =>
      reconcileRoleSearch(tx, {
        limit: options.limit ?? SEARCH_RECONCILE_LIMIT,
        traceId: trace.traceId,
      }),
  );
}
