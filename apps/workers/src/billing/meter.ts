/**
 * Stripe meter reporter (T-508 part 3b, docs/design/T-508.md section 8). Run every 10 minutes.
 *
 * - Lists users with pending usage (ids only, `billing_meter`), then per user under `billing_sync`:
 *   rows of a meter Stripe does not bill, and every row of a user with no Stripe customer (free
 *   plan), become `local`; rows older than 30 days become `expired` and are alerted, never sent
 *   (Stripe accepts timestamps up to 35 days old).
 * - The rest go to the Stripe Meter one at a time per customer (Stripe allows one call in flight per
 *   customer and meter), with `identifier = usage_ledger.id` so Stripe dedupes a resend. No
 *   transaction is open during a Stripe call; rows sent before a failure are still marked sent.
 */
import { randomUUID } from 'node:crypto';
import type { StripePort } from '@autopilot/billing';
import {
  listMeterUsers,
  loadBillingCustomerId,
  loadPendingUsage,
  markUsage,
  STRIPE_REPORTED_METER,
  type DataAccess,
  type PendingUsage,
  type Tx,
} from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';

/** The Stripe Meter's event name (runbook: create it with this name). */
export const METER_EVENT_NAME = 'autopilot_applications';
export const METER_MAX_AGE_DAYS = 30;
const DAY_MS = 86_400_000;
const USERS_PER_RUN = 500;
const ROWS_PER_USER = 500;
const PARALLEL_USERS = 4;

export interface MeterReportDeps {
  readonly data: Pick<DataAccess, 'withSystemTx'>;
  readonly stripe: Pick<StripePort, 'reportMeterEvent'>;
  readonly now?: () => Date;
  /** Called with the number of rows expired unsent in this run, when there are any (alarm). */
  readonly onExpired?: (count: number) => void;
}

export interface MeterReportSummary {
  readonly users: number;
  readonly sent: number;
  readonly local: number;
  readonly expired: number;
  /** Users whose sending stopped on a Stripe error; their rows stay pending for the next run. */
  readonly failedUsers: number;
}

interface UserOutcome {
  sent: number;
  local: number;
  expired: number;
  failed: boolean;
}

const traceId = () => currentTraceId() ?? `billing-meter:${randomUUID()}`;

/** Sort one user's pending rows: what to send, what stays local, what is too old. */
function triage(rows: readonly PendingUsage[], hasCustomer: boolean, cutoff: Date) {
  const send: PendingUsage[] = [];
  const local: string[] = [];
  const expired: string[] = [];
  for (const r of rows) {
    if (r.meter !== STRIPE_REPORTED_METER || !hasCustomer) local.push(r.id);
    else if (r.createdAt < cutoff) expired.push(r.id);
    else send.push(r);
  }
  return { send, local, expired };
}

async function reportUser(deps: MeterReportDeps, userId: string, now: Date): Promise<UserOutcome> {
  const sync = <T>(reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
    deps.data.withSystemTx({ scope: 'billing_sync', userId, reason, traceId: traceId() }, fn);
  const cutoff = new Date(now.getTime() - METER_MAX_AGE_DAYS * DAY_MS);
  const plan = await sync('triage usage for Stripe meter', async (tx) => {
    const customerId = await loadBillingCustomerId(tx, userId);
    const t = triage(
      await loadPendingUsage(tx, userId, ROWS_PER_USER),
      customerId !== null,
      cutoff,
    );
    await markUsage(tx, userId, t.local, 'local', now);
    await markUsage(tx, userId, t.expired, 'expired', now);
    return { customerId, send: t.send, local: t.local.length, expired: t.expired.length };
  });
  const sent: string[] = [];
  let failed = false;
  if (plan.customerId !== null) {
    for (const r of plan.send) {
      try {
        await deps.stripe.reportMeterEvent({
          eventName: METER_EVENT_NAME,
          customerId: plan.customerId,
          value: r.quantity,
          identifier: r.id,
          timestamp: r.createdAt,
        });
      } catch {
        failed = true; // the rest stay pending; Stripe dedupes any resend by identifier
        break;
      }
      sent.push(r.id);
    }
  }
  if (sent.length > 0)
    await sync('mark usage sent to Stripe', (tx) => markUsage(tx, userId, sent, 'sent', now));
  return { sent: sent.length, local: plan.local, expired: plan.expired, failed };
}

/** `signal` (the scheduler's timeout) stops the run between user batches; the rest go next run. */
export async function reportMeterUsage(
  deps: MeterReportDeps,
  signal?: AbortSignal,
): Promise<MeterReportSummary> {
  const now = (deps.now ?? (() => new Date()))();
  const users = await deps.data.withSystemTx(
    { scope: 'billing_meter', reason: 'list usage to report to Stripe', traceId: traceId() },
    (tx) => listMeterUsers(tx, USERS_PER_RUN),
  );
  const total = { users: users.length, sent: 0, local: 0, expired: 0, failedUsers: 0 };
  // A few users at a time; each user's (so each customer's) calls stay strictly sequential.
  for (let i = 0; i < users.length; i += PARALLEL_USERS) {
    if (signal?.aborted === true) break;
    const batch = users.slice(i, i + PARALLEL_USERS);
    for (const o of await Promise.all(batch.map((u) => reportUser(deps, u, now)))) {
      total.sent += o.sent;
      total.local += o.local;
      total.expired += o.expired;
      if (o.failed) total.failedUsers += 1;
    }
  }
  if (total.expired > 0) deps.onExpired?.(total.expired);
  return total;
}
