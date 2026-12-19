/**
 * Outbox dispatcher (T-107). Leases due outbox rows (system scope
 * `outbox_drain`), hands each to the handler for its topic, then marks it
 * delivered or schedules a retry. Workflow handlers start the workflow with
 * the outbox idempotency key as its id, so a re-delivered row never starts a
 * second run: delivery is at-least-once, the effect exactly-once.
 */
import type { OutboxPayload, OutboxTopic } from '@autopilot/contracts';
import {
  claimOutbox,
  markOutboxDelivered,
  markOutboxFailed,
  waitingWorkflowOf,
  type DataAccess,
  type OutboxMessage,
} from '@autopilot/db';
import { currentTraceId, withExtractedContext } from '@autopilot/observability';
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

export async function drainOutboxOnce(
  data: DataAccess,
  handlers: OutboxHandlers,
  limit = 50,
): Promise<DrainResult> {
  const topics = Object.keys(handlers) as OutboxTopic[];
  const request = {
    scope: 'outbox_drain' as const,
    reason: 'outbox dispatch',
    traceId: currentTraceId() ?? 'outbox',
  };
  const messages = await data.withSystemTx(request, (tx) => claimOutbox(tx, limit, topics));
  const delivered: string[] = [];
  let failed = 0;
  for (const message of messages) {
    const handler = handlers[message.topic] as OutboxHandler<OutboxTopic> | undefined;
    try {
      if (handler === undefined) throw new Error(`no handler for ${message.topic}`);
      await withExtractedContext(message.payload.trace, `outbox ${message.topic}`, () =>
        handler(message),
      );
      delivered.push(message.id);
    } catch {
      failed += 1;
      await data.withSystemTx(request, (tx) => markOutboxFailed(tx, message));
    }
  }
  await data.withSystemTx(request, (tx) => markOutboxDelivered(tx, delivered));
  return { delivered: delivered.length, failed };
}
