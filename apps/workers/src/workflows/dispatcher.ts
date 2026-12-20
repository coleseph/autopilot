/**
 * Outbox dispatcher (T-107). Leases due outbox rows (system scope
 * `outbox_drain`), hands each to the handler for its topic, then marks it
 * delivered or schedules a retry. Workflow handlers start the workflow with
 * the outbox idempotency key as its id, so a re-delivered row never starts a
 * second run: delivery is at-least-once, the effect exactly-once.
 */
import type { OutboxPayload, OutboxTopic } from '@autopilot/contracts';
import { AppError } from '@autopilot/contracts';
import {
  claimOutboxBatch,
  markOutboxDelivered,
  markOutboxFailed,
  OUTBOX_ERROR_CODE,
  waitingWorkflowOf,
  type DataAccess,
  type OutboxMessage,
} from '@autopilot/db';
import {
  createLogger,
  currentTraceId,
  withExtractedContext,
  type Logger,
} from '@autopilot/observability';
import { DBOS } from '@dbos-inc/dbos-sdk';
import type { WorkflowDefinition } from './define.js';
import { NEEDS_YOU_TOPIC } from './steps.js';

export type OutboxHandler<T extends OutboxTopic> = (message: OutboxMessage<T>) => Promise<void>;
export type OutboxHandlers = { [T in OutboxTopic]?: OutboxHandler<T> };

/** Handler that starts `workflow` with the message's ids (trace stays in the envelope). */
export function startsWorkflow<T extends OutboxTopic, I>(
  _topic: T,
  workflow: WorkflowDefinition<I>,
  toInput: (payload: OutboxPayload<T>) => I,
): OutboxHandler<T> {
  return async (message) => {
    await workflow.start(toInput(message.payload), { workflowId: message.idempotencyKey });
  };
}

/**
 * T-410: the user cleared the needs-you items of an application whose workflow waits in
 * `waitForUser`. The payload names the application item; its workflow id is read under the
 * owner's RLS scope. DBOS delivers a message once per idempotency key, so a re-delivered outbox
 * row does not resume twice.
 */
export function forwardNeedsYouResolution(
  data: DataAccess,
): OutboxHandler<'workflow.needs_you_resolved'> {
  return async (message) => {
    const { itemId, userId, resolution } = message.payload;
    const workflowId = await data.withSystemTx(
      {
        scope: 'workflow_step',
        userId,
        reason: 'forward needs-you resolution',
        traceId: currentTraceId() ?? 'outbox',
      },
      (tx) => waitingWorkflowOf(tx, itemId),
    );
    if (workflowId === null) throw new Error('needs-you item names no workflow');
    await DBOS.send(workflowId, resolution, NEEDS_YOU_TOPIC, message.idempotencyKey);
  };
}

export interface DrainResult {
  readonly delivered: number;
  readonly failed: number;
}

/** Log events for the outbox (T-711). `outbox.dead` feeds an alarm (alert-rules.ts). */
export const OUTBOX_EVENTS = { failed: 'outbox.failed', dead: 'outbox.dead' } as const;

/** The part of the observability logger the drainer uses: ids, topic, attempt and code only. */
export type DrainLog = Pick<Logger, 'error'>;

let defaultLog: DrainLog | undefined;
function processLog(): DrainLog {
  defaultLog ??= createLogger({
    service: 'workers',
    env: process.env['ENV'] ?? 'dev',
    version: process.env['APP_VERSION'] ?? '0.0.0',
  });
  return defaultLog;
}

/**
 * A token for the row and the log: the AppError or SQLSTATE code, else the error class name,
 * else `unknown`. Never the message, which can carry values.
 */
export function outboxErrorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && OUTBOX_ERROR_CODE.test(code)) return code;
    const name = (err as { name?: unknown }).name;
    if (typeof name === 'string' && OUTBOX_ERROR_CODE.test(name)) return name;
  }
  return 'unknown';
}

interface Failure {
  readonly message: OutboxMessage;
  readonly errorCode: string;
}

/**
 * One drain pass (T-107, T-711). Claims due rows, runs each handler, then settles every row in one
 * transaction. Every failure is logged once (`outbox.failed`: topic, attempt, error code, the
 * message's trace id; no payload) and its code stored on the row; every row that goes dead is
 * logged as `outbox.dead`. The claim and the settle are audited only when they touch rows, so an
 * idle worker writes no audit rows.
 */
export async function drainOutboxOnce(
  data: DataAccess,
  handlers: OutboxHandlers,
  limit = 50,
  log: DrainLog = processLog(),
): Promise<DrainResult> {
  const topics = Object.keys(handlers) as OutboxTopic[];
  const request = {
    scope: 'outbox_drain' as const,
    reason: 'outbox dispatch',
    traceId: currentTraceId() ?? 'outbox',
  };
  const claim = await data.withSystemTxIfAny(
    request,
    (tx) => claimOutboxBatch(tx, limit, topics),
    (c) => c.messages.length + c.dead.length,
  );
  for (const row of claim.dead)
    log.error('outbox row dead', {
      event: OUTBOX_EVENTS.dead,
      queue: row.topic,
      attempt: row.attempts,
      errorCode: row.errorCode,
    });
  const delivered: string[] = [];
  const failures: Failure[] = [];
  for (const message of claim.messages) {
    const handler = handlers[message.topic] as OutboxHandler<OutboxTopic> | undefined;
    // The handler runs, and a failure is logged, inside the message's trace: the line carries its id.
    await withExtractedContext(message.payload.trace, `outbox ${message.topic}`, async () => {
      try {
        if (handler === undefined) throw new AppError('internal', 'no handler for topic');
        await handler(message);
        delivered.push(message.id);
      } catch (err) {
        const errorCode = handler === undefined ? 'no_handler' : outboxErrorCode(err);
        failures.push({ message, errorCode });
        log.error('outbox handler failed', {
          event: OUTBOX_EVENTS.failed,
          queue: message.topic,
          attempt: message.attempts,
          errorCode,
          userId: message.userId,
          err,
        });
      }
    });
  }
  const outcomes = await data.withSystemTxIfAny(
    request,
    async (tx) => {
      await markOutboxDelivered(tx, delivered);
      const out: { failure: Failure; outcome: 'retry' | 'dead' }[] = [];
      for (const failure of failures)
        out.push({
          failure,
          outcome: await markOutboxFailed(tx, failure.message, failure.errorCode),
        });
      return out;
    },
    (out) => delivered.length + out.length,
  );
  for (const { failure, outcome } of outcomes)
    if (outcome === 'dead')
      log.error('outbox row dead', {
        event: OUTBOX_EVENTS.dead,
        queue: failure.message.topic,
        attempt: failure.message.attempts,
        errorCode: failure.errorCode,
      });
  return { delivered: delivered.length, failed: failures.length + claim.dead.length };
}
