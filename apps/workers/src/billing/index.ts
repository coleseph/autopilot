import { startsWorkflow } from '../workflows/dispatcher.js';
import type { WorkflowDefinition } from '../workflows/define.js';
import type { BillingSyncInput } from './sync.js';
export {
  reconcileBilling,
  RECONCILE_LOOKBACK_DAYS,
  STALE_SYNC_HOURS,
  type ReconcileDeps,
  type ReconcileSummary,
} from './reconcile.js';

export {
  BillingSyncInput,
  registerBillingSync,
  type BillingSyncDeps,
  type BillingSyncOutcome,
} from './sync.js';

/**
 * Outbox handler for `billing.sync`. The outbox key (`stripe:<eventId>`) is the workflow id, so a
 * re-delivered row joins the same run and every new event gets a run of its own.
 */
export const billingSyncHandler = (workflow: WorkflowDefinition<BillingSyncInput>) =>
  startsWorkflow('billing.sync', workflow, (p) => ({
    userId: p.userId,
    stripeEventId: p.stripeEventId,
  }));

export {
  METER_EVENT_NAME,
  METER_MAX_AGE_DAYS,
  reportMeterUsage,
  type MeterReportDeps,
  type MeterReportSummary,
} from './meter.js';
export { stripeDeletionHook, type StripeDeletionHookDeps } from './deletion-hook.js';
