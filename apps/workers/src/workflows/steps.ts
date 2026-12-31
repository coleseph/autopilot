/**
 * Step helpers for application workflows (T-107).
 *
 * A DBOS step is checkpointed once it returns, so a crash *before* that point
 * re-runs the step on recovery. Every helper here is therefore idempotent:
 * `transitionStep` recognises a transition it already committed, and external
 * effects must carry an idempotency key (see `effectKey`).
 */
import type { ApplicationEvent, ApplicationState, TransitionReason } from '@autopilot/contracts';
import { InvalidTransitionError } from '@autopilot/core';
import {
  applyTransition,
  raiseApplicationNeedsYou,
  readApplicationHead,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { DBOS } from '@dbos-inc/dbos-sdk';

/** Default retry policy: 5 attempts, 2 s doubling, capped at 5 min. */
export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly intervalSeconds: number;
  readonly backoffRate: number;
  readonly maxIntervalSeconds: number;
}

export const DEFAULT_RETRY: RetryPolicy = {
  maxAttempts: 5,
  intervalSeconds: 2,
  backoffRate: 2,
  maxIntervalSeconds: 300,
};

export interface StepOptions {
  readonly retry?: false | Partial<RetryPolicy>;
}

/** Run `fn` as a checkpointed step with retries and exponential backoff. */
export function step<T>(name: string, fn: () => Promise<T>, options: StepOptions = {}): Promise<T> {
  const retry =
    options.retry === false
      ? { retriesAllowed: false }
      : // Without this DBOS ignores the numbers beside it and runs the step once.
        { retriesAllowed: true, ...DEFAULT_RETRY, ...options.retry };
  return DBOS.runStep(fn, { name, ...retry });
}

/** Stable idempotency key for an external effect made by the current workflow step. */
export function effectKey(label: string): string {
  return `${DBOS.workflowID ?? 'no-workflow'}:${label}`;
}

export interface TransitionStepInput {
  readonly userId: string;
  readonly applicationId: string;
  readonly event: ApplicationEvent;
  readonly worker: string;
  readonly reason?: TransitionReason;
  /**
   * Writes that must commit with the transition, in its transaction: a needs_you state and its
   * queue item (T-410) are never visible apart. Runs only when the transition applies; an
   * `already_applied` attempt committed them together before.
   */
  readonly withTransition?: (tx: Tx) => Promise<unknown>;
}

export type TransitionOutcome =
  | { readonly kind: 'applied'; readonly to: ApplicationState }
  | { readonly kind: 'already_applied'; readonly to: ApplicationState }
  | { readonly kind: 'not_applicable'; readonly state: ApplicationState };

/**
 * Apply a transition as workflow step `name`. If a previous attempt committed
 * it and crashed before the checkpoint, the latest event row is this event by
 * this worker, and the step reports `already_applied` instead of failing.
 * An edge that no longer applies (the user moved the application meanwhile)
 * is `not_applicable`, never an exception that would retry forever.
 */
export function transitionStep(
  data: DataAccess,
  name: string,
  input: TransitionStepInput,
): Promise<TransitionOutcome> {
  const actor = `worker:${input.worker}` as const;
  return step(
    name,
    () =>
      data.withSystemTx(
        {
          scope: 'workflow_step',
          userId: input.userId,
          reason: `workflow ${DBOS.workflowID ?? ''} ${name}`.trim(),
          trace: currentOrigin(),
        },
        async (tx): Promise<TransitionOutcome> => {
          const row = await readApplicationHead(tx, input.applicationId);
          if (row === null) return { kind: 'not_applicable', state: 'withdrawn' };
          // No legal path applies the same event twice in a row, so a matching
          // latest event by this worker means an earlier attempt committed.
          if (row.lastEvent?.event === input.event && row.lastEvent.actor === actor) {
            return { kind: 'already_applied', to: row.state };
          }
          let to: ApplicationState;
          try {
            const applied = await applyTransition(tx, {
              applicationId: input.applicationId,
              event: input.event,
              actor,
              ...(input.reason ? { reason: input.reason } : {}),
              trace: currentOrigin(),
            });
            to = applied.to;
          } catch (err) {
            if (err instanceof InvalidTransitionError)
              return { kind: 'not_applicable', state: row.state };
            throw err;
          }
          // Outside the try: only applyTransition's own refusal means "no longer applies".
          await input.withTransition?.(tx);
          return { kind: 'applied', to };
        },
      ),
    { retry: { maxAttempts: 3 } },
  );
}

export const NEEDS_YOU_TOPIC = 'needs_you.resolution';
export type NeedsYouResolution = 'resolved' | 'withdraw';

/**
 * Human wait: move the application to needs_you and, in the same transaction, raise its
 * needs-you queue item (T-410) naming this workflow, then wait (durably, across restarts) for the
 * user's resolution message sent with `DBOS.send(workflowId, resolution,
 * NEEDS_YOU_TOPIC)` (the worker forwards `workflow.needs_you_resolved`). Returns 'timeout' if none arrives in time;
 * the application then stays in needs_you for the user.
 */
export async function waitForUser(
  data: DataAccess,
  input: Omit<TransitionStepInput, 'event'> & {
    readonly reason: TransitionReason;
    readonly timeoutSeconds: number;
  },
): Promise<NeedsYouResolution | 'timeout'> {
  // The queue item the user resolves (T-410) commits with the state; it names this workflow so the
  // resolution reaches it.
  const raised = await transitionStep(data, 'raise_needs_you', {
    ...input,
    event: 'raise_needs_you',
    withTransition: (tx) =>
      raiseApplicationNeedsYou(tx, {
        userId: input.userId,
        applicationId: input.applicationId,
        reason: input.reason,
        workflowId: DBOS.workflowID ?? 'no-workflow',
      }),
  });
  if (raised.kind === 'not_applicable') return 'timeout';
  const message = await DBOS.recv<NeedsYouResolution>(NEEDS_YOU_TOPIC, input.timeoutSeconds);
  if (message === null) return 'timeout';
  const event = message === 'withdraw' ? 'withdraw' : 'resolve_needs_you';
  await transitionStep(data, `after_needs_you_${message}`, { ...input, event });
  return message;
}
