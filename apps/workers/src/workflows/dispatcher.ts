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
  extendOutboxLease,
  markOutboxDelivered,
  markOutboxFailed,
  OUTBOX_ERROR_CODE,
  OUTBOX_LEASE_SECONDS,
  releaseOutbox,
  waitingWorkflowOf,
  type DataAccess,
  type OutboxMessage,
} from '@autopilot/db';
import { createLogger, withWorkflowTrace, type Logger } from '@autopilot/observability';
import { DBOS } from '@dbos-inc/dbos-sdk';
import type { WorkflowDefinition } from './define.js';
import { NEEDS_YOU_TOPIC } from './steps.js';
import {
  outboxDeadHooks,
  outboxDeliveries,
  outboxDeliveryDuration,
  outboxTraceMissing,
} from '../runtime/metrics.js';

import { currentOrigin } from '@autopilot/observability';
export type OutboxHandler<T extends OutboxTopic> = (message: OutboxMessage<T>) => Promise<void>;
export type OutboxHandlers = { [T in OutboxTopic]?: OutboxHandler<T> };

/**
 * T-810: runs once a parsed row of its topic goes dead (its last attempt failed), after the row is
 * marked dead, inside the row's trace. It tells the user what the dead row meant (the draft never
 * started) instead of leaving the application waiting forever. It must be idempotent: an admin can
 * requeue a dead row, and it can die again. A hook that throws is logged and counted; the row
 * stays dead either way. Rows that die at claim (bad payload, unknown topic) have no parsed
 * message and run no hook.
 */
export type OutboxDeadHook<T extends OutboxTopic> = (message: OutboxMessage<T>) => Promise<void>;
export type OutboxDeadHooks = { [T in OutboxTopic]?: OutboxDeadHook<T> };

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
        trace: currentOrigin(),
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
export const OUTBOX_EVENTS = {
  failed: 'outbox.failed',
  dead: 'outbox.dead',
  /** This worker's claim ran out and another worker holds the row now; nothing was settled. */
  leaseLost: 'outbox.lease_lost',
  /** A topic's dead hook threw: the row is dead (the outbox-dead alarm fires) and the user was not told. */
  deadHookFailed: 'outbox.dead_hook_failed',
} as const;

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

export interface DispatcherOptions {
  /** Handlers running at once in this process. */
  readonly concurrency?: number;
  /** At most this many of one topic at once, so one slow topic cannot take every slot. */
  readonly perTopic?: number;
  /** At most this many of one user's messages at once. */
  readonly perUser?: number;
  /** Lease per claim; extended every third of it while the handler runs. */
  readonly leaseSeconds?: number;
  readonly log?: DrainLog;
  /** Called whenever a handler's slot frees up, so the loop can claim again without waiting. */
  readonly onSlotFree?: () => void;
  /** T-810: per-topic hooks for rows that go dead after their last attempt. */
  readonly deadHooks?: OutboxDeadHooks;
}

export interface OutboxDispatcher {
  /**
   * Claims up to the free slots and starts those handlers without waiting for them. Returns how
   * many rows it took (started, or dead at claim); 0 means nothing to do or no free slot.
   */
  pump(): Promise<number>;
  /** Resolves once no handler is running. */
  settled(): Promise<void>;
  /** Totals since the dispatcher was created. */
  stats(): DrainResult;
  readonly inFlight: number;
}

const DEFAULTS = { concurrency: 8, perTopic: 4, perUser: 2 } as const;

/**
 * The outbox dispatcher (T-107, T-711). Each claimed row runs in its own slot: a slow handler holds
 * one slot, never the others, and its lease is extended while it runs, so no other worker
 * re-leases and delivers it twice. A row whose topic or user is at its limit goes back to the
 * queue unrun (no attempt counted). Each row is settled on its own as soon as its handler ends.
 *
 * Every failure is logged once (`outbox.failed`: topic, attempt, error code, the message's trace
 * id; no payload) and its code stored on the row; every row that goes dead is logged as
 * `outbox.dead`. Claims, extensions, releases and settles are audited only when they touch rows,
 * so an idle worker writes no audit rows.
 *
 * Every lease operation is fenced on the claim's `leaseId`. If a heartbeat slips past the lease
 * and another worker re-claims the row, this worker's extend, release and settle all become no-ops:
 * it logs `outbox.lease_lost`, does not count the row, and the new owner settles it. The handler
 * may still have run twice in that case, so handlers stay idempotent by `idempotencyKey`.
 */
export function createOutboxDispatcher(
  data: DataAccess,
  handlers: OutboxHandlers,
  options: DispatcherOptions = {},
): OutboxDispatcher {
  const concurrency = options.concurrency ?? DEFAULTS.concurrency;
  const perTopic = options.perTopic ?? DEFAULTS.perTopic;
  const perUser = options.perUser ?? DEFAULTS.perUser;
  const leaseSeconds = options.leaseSeconds ?? OUTBOX_LEASE_SECONDS;
  const log = options.log ?? processLog();
  for (const [name, n] of Object.entries({ concurrency, perTopic, perUser }))
    if (!Number.isInteger(n) || n < 1) throw new Error(`dispatcher ${name} must be at least 1`);
  const allTopics = Object.keys(handlers) as OutboxTopic[];
  const byTopic = new Map<string, number>();
  const byUser = new Map<string, number>();
  const running = new Set<Promise<void>>();
  let delivered = 0;
  let failed = 0;
  const request = (reason: string) => ({
    scope: 'outbox_drain' as const,
    reason,
    trace: currentOrigin(),
  });
  const bump = (m: Map<string, number>, k: string, d: number) => {
    const n = (m.get(k) ?? 0) + d;
    if (n === 0) m.delete(k);
    else m.set(k, n);
  };
  const logDead = (topic: string, attempt: number, errorCode: string) => {
    log.error('outbox row dead', { event: OUTBOX_EVENTS.dead, queue: topic, attempt, errorCode });
  };

  const runDeadHook = async (message: OutboxMessage): Promise<void> => {
    const hook = options.deadHooks?.[message.topic] as OutboxDeadHook<OutboxTopic> | undefined;
    if (hook === undefined) return;
    try {
      await withWorkflowTrace(
        message.payload.trace,
        `outbox dead ${message.topic}`,
        message.idempotencyKey,
        () => hook(message),
      );
      outboxDeadHooks.add(1, { topic: message.topic, outcome: 'ok' });
    } catch (err) {
      outboxDeadHooks.add(1, { topic: message.topic, outcome: 'failed' });
      log.error('outbox dead hook failed', {
        event: OUTBOX_EVENTS.deadHookFailed,
        queue: message.topic,
        attempt: message.attempts,
        errorCode: outboxErrorCode(err),
        userId: message.userId,
      });
    }
  };

  const logLeaseLost = (message: OutboxMessage) => {
    log.error('outbox lease lost', {
      event: OUTBOX_EVENTS.leaseLost,
      queue: message.topic,
      attempt: message.attempts,
      errorCode: 'lease_lost',
      userId: message.userId,
    });
  };

  async function settle(
    message: OutboxMessage,
    errorCode: string | null,
  ): Promise<'ok' | 'failed' | 'dead' | 'lease_lost'> {
    const outcome = await data.withSystemTxIfAny(
      request('outbox settle'),
      async (tx) => {
        if (errorCode === null)
          return (await markOutboxDelivered(tx, [message])) > 0 ? 'delivered' : 'lost';
        return markOutboxFailed(tx, message, errorCode);
      },
      (o) => (o === 'lost' ? 0 : 1),
    );
    if (outcome === 'lost') {
      logLeaseLost(message);
      return 'lease_lost';
    }
    if (outcome === 'delivered') delivered += 1;
    else failed += 1;
    if (outcome === 'dead' && errorCode !== null) {
      logDead(message.topic, message.attempts, errorCode);
      await runDeadHook(message);
    }
    return outcome === 'delivered' ? 'ok' : outcome === 'dead' ? 'dead' : 'failed';
  }

  async function run(message: OutboxMessage): Promise<void> {
    const handler = handlers[message.topic] as OutboxHandler<OutboxTopic> | undefined;
    if (message.payload.trace === undefined) outboxTraceMissing.add(1, { topic: message.topic });
    const every = Math.max(250, Math.floor((leaseSeconds * 1000) / 3));
    const lease = { lost: false };
    const heartbeat = setInterval(() => {
      if (lease.lost) return;
      data
        .withSystemTxIfAny(
          request('outbox lease extension'),
          (tx) => extendOutboxLease(tx, message, leaseSeconds),
          (ok) => (ok ? 1 : 0),
        )
        .then((ok) => {
          if (!ok) lease.lost = true;
        })
        .catch((err: unknown) => {
          log.error('outbox lease extension failed', {
            event: OUTBOX_EVENTS.failed,
            queue: message.topic,
            errorCode: outboxErrorCode(err),
          });
        });
    }, every);
    const startedMs = Date.now();
    let errorCode: string | null;
    try {
      // The handler runs, and a failure is logged, inside the message's trace: the line carries its id.
      errorCode = await withWorkflowTrace(
        message.payload.trace,
        `outbox ${message.topic}`,
        message.idempotencyKey,
        async (): Promise<string | null> => {
          try {
            if (handler === undefined) throw new AppError('internal', 'no handler for topic');
            await handler(message);
            return null;
          } catch (err) {
            const code = handler === undefined ? 'no_handler' : outboxErrorCode(err);
            log.error('outbox handler failed', {
              event: OUTBOX_EVENTS.failed,
              queue: message.topic,
              attempt: message.attempts,
              errorCode: code,
              userId: message.userId,
              err,
            });
            return code;
          }
        },
      );
    } finally {
      clearInterval(heartbeat);
    }
    outboxDeliveryDuration.record(Date.now() - startedMs, { topic: message.topic });
    // A lost claim is never settled: the row belongs to whoever re-claimed it.
    let outcome: 'ok' | 'failed' | 'dead' | 'lease_lost' = 'lease_lost';
    if (lease.lost) logLeaseLost(message);
    else outcome = await settle(message, errorCode);
    outboxDeliveries.add(1, { topic: message.topic, outcome });
  }

  function start(message: OutboxMessage): void {
    bump(byTopic, message.topic, 1);
    bump(byUser, message.userId, 1);
    const p = run(message)
      .catch((err: unknown) => {
        // Settling failed (database down): the lease runs out and the row is retried.
        log.error('outbox settle failed', {
          event: OUTBOX_EVENTS.failed,
          queue: message.topic,
          errorCode: outboxErrorCode(err),
        });
      })
      .finally(() => {
        bump(byTopic, message.topic, -1);
        bump(byUser, message.userId, -1);
        running.delete(p);
        options.onSlotFree?.();
      });
    running.add(p);
  }

  return {
    get inFlight() {
      return running.size;
    },
    stats: () => ({ delivered, failed }),
    async settled() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
    async pump() {
      const free = concurrency - running.size;
      // Topics already at their limit are not claimed at all.
      const topics = allTopics.filter((t) => (byTopic.get(t) ?? 0) < perTopic);
      if (free <= 0 || topics.length === 0) return 0;
      const claim = await data.withSystemTxIfAny(
        request('outbox dispatch'),
        (tx) => claimOutboxBatch(tx, free, topics, leaseSeconds),
        (c) => c.messages.length + c.dead.length,
      );
      for (const row of claim.dead) {
        failed += 1;
        outboxDeliveries.add(1, { topic: row.topic, outcome: 'dead' });
        logDead(row.topic, row.attempts, row.errorCode);
      }
      const back: OutboxMessage[] = [];
      for (const message of claim.messages) {
        if (
          (byTopic.get(message.topic) ?? 0) >= perTopic ||
          (byUser.get(message.userId) ?? 0) >= perUser
        )
          back.push(message);
        else start(message);
      }
      if (back.length > 0)
        await data.withSystemTxIfAny(
          request('outbox release'),
          (tx) => releaseOutbox(tx, back),
          (n) => n,
        );
      return claim.messages.length - back.length + claim.dead.length;
    },
  };
}

/**
 * One pass, waited out (tests, scripts): claims up to `limit` rows, runs them all (no per-topic or
 * per-user cap), and resolves when every one is settled.
 */
export async function drainOutboxOnce(
  data: DataAccess,
  handlers: OutboxHandlers,
  limit = 50,
  log: DrainLog = processLog(),
): Promise<DrainResult> {
  const d = createOutboxDispatcher(data, handlers, {
    concurrency: limit,
    perTopic: limit,
    perUser: limit,
    log,
  });
  await d.pump();
  await d.settled();
  return d.stats();
}
