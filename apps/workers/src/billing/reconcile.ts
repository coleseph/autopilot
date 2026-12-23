/**
 * Nightly billing reconcile (T-508 part 2c, docs/design/T-508.md section 5). Webhooks can be lost:
 * this re-syncs, from Stripe, every account on a paid plan and every account whose subscription
 * changed in the last 40 days, and counts accounts whose last sync is older than 26 hours (alert).
 *
 * Each account gets its own `billing.sync` run with the id `billing.reconcile:<UTC date>:<user>`,
 * so running the job twice on one day starts nothing new. Only user ids leave the database.
 *
 * With `stripe`, it also counts accounts that own more than one Stripe customer (searched by
 * `metadata.user_id`). That happens only when a checkout's customer link failed and was retried
 * after Stripe's 24-hour idempotency window; the database still links exactly one, and the alert
 * asks a person to look at the orphan (runbook).
 */
import type { StripePort } from '@autopilot/billing';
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
  readonly stripe?: Pick<StripePort, 'customersForUser'>;
  /** Called with the number of accounts owning more than one Stripe customer, when any (alert). */
  readonly onDuplicateCustomers?: (count: number) => void;
}

export interface ReconcileSummary {
  readonly started: number;
  readonly stale: number;
  /** Accounts with more than one Stripe customer; null when the check did not run. */
  readonly duplicateCustomers: number | null;
}

/** Accounts owning more than one customer. A failed search skips that account (next night retries). */
async function countDuplicateCustomers(
  stripe: Pick<StripePort, 'customersForUser'>,
  userIds: readonly string[],
): Promise<number> {
  let n = 0;
  for (const id of userIds) {
    try {
      if ((await stripe.customersForUser(id)).length > 1) n += 1;
    } catch {
      continue;
    }
  }
  return n;
}

/** `signal` (the scheduler's timeout) stops between users; the rest are picked up the next night. */
export async function reconcileBilling(
  deps: ReconcileDeps,
  signal?: AbortSignal,
): Promise<ReconcileSummary> {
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
  let started = 0;
  for (const u of users) {
    if (signal?.aborted === true) break;
    started += 1;
    await deps.workflow.start(
      { userId: u.userId, stripeEventId: null },
      { workflowId: `billing.reconcile:${day}:${u.userId}` },
    );
  }
  const stale = users.filter((u) => u.stale).length;
  if (stale > 0) deps.onStale?.(stale);
  const duplicateCustomers =
    deps.stripe === undefined || signal?.aborted === true
      ? null
      : await countDuplicateCustomers(
          deps.stripe,
          users.map((u) => u.userId),
        );
  if (duplicateCustomers !== null && duplicateCustomers > 0)
    deps.onDuplicateCustomers?.(duplicateCustomers);
  return { started, stale, duplicateCustomers };
}
