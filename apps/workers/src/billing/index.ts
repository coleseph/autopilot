import { startsWorkflow } from '../workflows/dispatcher.js';
import type { WorkflowDefinition } from '../workflows/define.js';
import type { BillingSyncInput } from './sync.js';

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
