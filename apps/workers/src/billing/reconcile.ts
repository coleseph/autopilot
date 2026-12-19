/**
 * Nightly billing reconcile (T-508 part 2c, docs/design/T-508.md section 5). Webhooks can be lost:
 * this re-syncs, from Stripe, every account on a paid plan and every account whose subscription
 * changed in the last 40 days, and counts accounts whose last sync is older than 26 hours (alert).
 *
 * Each account gets its own `billing.sync` run with the id `billing.reconcile:<UTC date>:<user>`,
 * so running the job twice on one day starts nothing new. Only user ids leave the database.
 */
import { listBillingReconcileUsers, type DataAccess } from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import type { WorkflowDefinition } from '../workflows/define.js';
import type { BillingSyncInput } from './sync.js';

const DAY_MS = 86_400_000;
export const RECONCILE_LOOKBACK_DAYS = 40;
export const STALE_SYNC_HOURS = 26;

export interface ReconcileDeps {
  readonly data: DataAccess;
  readonly workflow: WorkflowDefinition<BillingSyncInput>;
  readonly now?: () => Date;
  /** Called with the number of stale accounts when there is at least one (metric or alarm). */
  readonly onStale?: (count: number) => void;
}

export interface ReconcileSummary {
  readonly started: number;
  readonly stale: number;
}

export async function reconcileBilling(deps: ReconcileDeps): Promise<ReconcileSummary> {
  const now = (deps.now ?? (() => new Date()))();
  const users = await deps.data.withSystemTx(
    {
      scope: 'billing_reconcile',
      reason: 'nightly billing reconcile',
      traceId: currentTraceId() ?? `billing-reconcile:${randomUUID()}`,
    },
    (tx) =>
      listBillingReconcileUsers(
        tx,
        new Date(now.getTime() - RECONCILE_LOOKBACK_DAYS * DAY_MS),
        new Date(now.getTime() - STALE_SYNC_HOURS * 3_600_000),
      ),
  );
  const day = now.toISOString().slice(0, 10);
  for (const u of users) {
    await deps.workflow.start(
      { userId: u.userId, stripeEventId: null },
      { workflowId: `billing.reconcile:${day}:${u.userId}` },
    );
  }
  const stale = users.filter((u) => u.stale).length;
  if (stale > 0) deps.onStale?.(stale);
  return { started: users.length, stale };
}
