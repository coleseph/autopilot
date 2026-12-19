/**
 * T-706 part 2: an application whose job has closed must not sit in a queue or run. Every run lists
 * the applications (any user) that are still before submission and point at a closed job, through
 * the definer function of migration 0049 (scope `job_closure`, ids only), then moves each one to
 * needs_you with reason `job_closed` through the state machine and raises its needs-you item. The
 * per-user work runs under that user's own `workflow_step` scope. Idempotent: once an application
 * is in needs_you it no longer matches, and a lost race (the application moved on) is skipped.
 */
import { InvalidTransitionError } from '@autopilot/core';
import {
  ApplicationNotFoundError,
  applyTransition,
  listClosedJobApplications,
  raiseApplicationNeedsYou,
  type DataAccess,
} from '@autopilot/db';
import { currentTraceId, injectCarrier } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';

export const CLOSED_JOB_BATCH = 200;

export interface ClosedJobSweepSummary {
  readonly raised: number;
  /** Applications that moved on between the listing and the transition. */
  readonly skipped: number;
}

export async function runClosedJobSweep(deps: {
  readonly data: DataAccess;
  readonly limit?: number;
}): Promise<ClosedJobSweepSummary> {
  const traceId = currentTraceId() ?? randomUUID();
  const due = await deps.data.withSystemTx(
    { scope: 'job_closure', reason: 'list applications on closed jobs', traceId },
    (tx) => listClosedJobApplications(tx, deps.limit ?? CLOSED_JOB_BATCH),
  );
  let raised = 0;
  let skipped = 0;
  for (const item of due) {
    const done = await deps.data.withSystemTx(
      {
        scope: 'workflow_step',
        userId: item.userId,
        reason: 'job closed: raise needs_you',
        traceId,
      },
      async (tx) => {
        try {
          await applyTransition(tx, {
            applicationId: item.applicationId,
            event: 'raise_needs_you',
            actor: 'worker:job_closure',
            reason: 'job_closed',
            trace: { traceId, carrier: injectCarrier() },
          });
        } catch (err) {
          if (err instanceof InvalidTransitionError || err instanceof ApplicationNotFoundError)
            return false;
          throw err;
        }
        await raiseApplicationNeedsYou(tx, {
          userId: item.userId,
          applicationId: item.applicationId,
          reason: 'job_closed',
          workflowId: null,
        });
        return true;
      },
    );
    if (done) raised += 1;
    else skipped += 1;
  }
  return { raised, skipped };
}
