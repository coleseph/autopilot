/**
 * Role backfill (T-961 design section 3): gives every job that has no role one, in batches of 1,000
 * roots, until the time budget is spent. It runs after the dedupe pass in the same scheduled task,
 * under the same per-root locks as the pass (packages/db job-roles.ts), so the two never act on one
 * group at once. Idempotent and resumable: it only looks at jobs whose `role_id` is null.
 */
import { backfillRolesBatch, countJobsWithoutRole, type DataAccess, type Tx } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

export const ROLE_BACKFILL_BATCH = 1_000;

export interface RoleBackfillSummary {
  batches: number;
  roots: number;
  /** Jobs still without a role after this run; zero means the backfill is complete. */
  remaining: number;
}

export async function runRoleBackfill(
  data: DataAccess,
  options: { budgetMs?: number; batch?: number; now?: () => number } = {},
): Promise<RoleBackfillSummary> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? 5 * 60_000);
  const trace = currentOrigin();
  const summary: RoleBackfillSummary = { batches: 0, roots: 0, remaining: 0 };
  const scope = { scope: 'discovery', reason: 'backfill job roles', trace } as const;
  for (;;) {
    const handled = await data.withSystemTx(scope, (tx: Tx) =>
      backfillRolesBatch(tx, {
        limit: options.batch ?? ROLE_BACKFILL_BATCH,
        traceId: trace.traceId,
      }),
    );
    if (handled === 0) break;
    summary.batches += 1;
    summary.roots += handled;
    if (now() >= deadline) break;
  }
  summary.remaining = await data.withSystemTx(scope, (tx: Tx) => countJobsWithoutRole(tx));
  return summary;
}
