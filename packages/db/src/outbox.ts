/**
 * Transactional outbox (T-107). Side effects of a state change are rows here,
 * written in the same transaction as the change; a drainer delivers them
 * afterwards (starts a durable workflow, sends a notification).
 *
 * Delivery is at-least-once with a lease: `claimOutbox` pushes `available_at`
 * forward instead of holding a lock across I/O, so a crashed drainer's rows
 * come back after the lease. Consumers dedupe on `idempotencyKey` (workflow
 * ids are the key), which makes the effect exactly-once.
 */
import { OUTBOX_PAYLOADS, type OutboxPayload, type OutboxTopic } from '@autopilot/contracts';
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { outbox } from './schema/platform.js';
import type { Tx } from './tx.js';

export interface OutboxMessage<T extends OutboxTopic = OutboxTopic> {
  readonly id: string;
  readonly userId: string;
  readonly topic: T;
  readonly payload: OutboxPayload<T>;
  readonly idempotencyKey: string;
  readonly attempts: number;
}

export const OUTBOX_LEASE_SECONDS = 300;
export const OUTBOX_MAX_ATTEMPTS = 8;

/**
 * Insert one message. Payload is validated (ids and enums only); a repeated key is a no-op.
 * Returns whether a new row was written.
 */
export async function enqueueOutbox<T extends OutboxTopic>(
  tx: Tx,
  message: { userId: string; topic: T; payload: OutboxPayload<T>; idempotencyKey: string },
): Promise<boolean> {
  const payload: unknown = OUTBOX_PAYLOADS[message.topic].parse(message.payload);
  const rows = await tx
    .insert(outbox)
    .values({
      userId: message.userId,
      topic: message.topic,
      payload,
      idempotencyKey: message.idempotencyKey,
      status: 'pending',
    })
    .onConflictDoNothing({ target: outbox.idempotencyKey })
    .returning({ id: outbox.id });
  return rows.length > 0;
}

/** A row that went to `dead` (T-711): ids and the error code only, never the payload. */
export interface DeadOutboxRow {
  readonly id: string;
  readonly topic: string;
  readonly attempts: number;
  readonly errorCode: string;
}

export interface OutboxClaim {
  readonly messages: OutboxMessage[];
  /** Leased rows whose topic or payload is invalid; already marked dead. */
  readonly dead: DeadOutboxRow[];
}

/** Error code stored on a row and logged: a short token, never a message (column check). */
export const OUTBOX_ERROR_CODE = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * Lease up to `limit` due messages, optionally only `topics` (run inside
 * withSystemTx scope `outbox_drain`). Rows with an unknown topic or an invalid payload go to
 * `dead` instead of being delivered.
 */
export async function claimOutbox(
  tx: Tx,
  limit = 50,
  topics?: readonly OutboxTopic[],
): Promise<OutboxMessage[]> {
  return (await claimOutboxBatch(tx, limit, topics)).messages;
}

function assertLease(seconds: number): void {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600)
    throw new Error('lease must be 1..3600 seconds');
}

/** `claimOutbox`, also reporting the rows it marked dead so the drainer can log them (T-711). */
export async function claimOutboxBatch(
  tx: Tx,
  limit = 50,
  topics?: readonly OutboxTopic[],
  leaseSeconds = OUTBOX_LEASE_SECONDS,
): Promise<OutboxClaim> {
  assertLease(leaseSeconds);
  const dead: DeadOutboxRow[] = [];
  if (topics?.length === 0) return { messages: [], dead };
  const due = or(isNull(outbox.availableAt), lte(outbox.availableAt, sql`now()`));
  const topicFilter = topics === undefined ? undefined : inArray(outbox.topic, [...topics]);
  const rows = await tx
    .select({ id: outbox.id })
    .from(outbox)
    .where(and(eq(outbox.status, 'pending'), due, topicFilter))
    .orderBy(asc(outbox.availableAt))
    .limit(limit)
    .for('update', { skipLocked: true });
  if (rows.length === 0) return { messages: [], dead };
  const leased = await tx
    .update(outbox)
    .set({
      attempts: sql`${outbox.attempts} + 1`,
      availableAt: sql`now() + make_interval(secs => ${leaseSeconds})`,
    })
    .where(
      inArray(
        outbox.id,
        rows.map((r) => r.id),
      ),
    )
    .returning();
  const messages: OutboxMessage[] = [];
  for (const row of leased) {
    const schema = (OUTBOX_PAYLOADS as Record<string, (typeof OUTBOX_PAYLOADS)[OutboxTopic]>)[
      row.topic
    ];
    const parsed = schema?.safeParse(row.payload);
    if (parsed?.success !== true || row.idempotencyKey === null) {
      const errorCode = schema === undefined ? 'unknown_topic' : 'invalid_payload';
      await tx
        .update(outbox)
        .set({ status: 'dead', lastErrorCode: errorCode })
        .where(eq(outbox.id, row.id));
      dead.push({ id: row.id, topic: row.topic, attempts: row.attempts, errorCode });
      continue;
    }
    messages.push({
      id: row.id,
      userId: row.userId,
      topic: row.topic as OutboxTopic,
      payload: parsed.data,
      idempotencyKey: row.idempotencyKey,
      attempts: row.attempts,
    });
  }
  return { messages, dead };
}

/**
 * Pushes a leased row's lease forward while its handler still runs (T-711), so a slow handler is
 * never re-leased and delivered twice. Returns whether the row was still pending.
 */
export async function extendOutboxLease(
  tx: Tx,
  id: string,
  leaseSeconds = OUTBOX_LEASE_SECONDS,
): Promise<boolean> {
  assertLease(leaseSeconds);
  const rows = await tx
    .update(outbox)
    .set({ availableAt: sql`now() + make_interval(secs => ${leaseSeconds})` })
    .where(and(eq(outbox.id, id), eq(outbox.status, 'pending')))
    .returning({ id: outbox.id });
  return rows.length > 0;
}

/**
 * Hands leased rows back without running them (a per-topic or per-user limit was full): due again
 * after `delaySeconds`, and the claim does not count as an attempt. Returns the rows released.
 */
export async function releaseOutbox(
  tx: Tx,
  ids: readonly string[],
  delaySeconds = 1,
): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await tx
    .update(outbox)
    .set({
      availableAt: sql`now() + make_interval(secs => ${delaySeconds})`,
      attempts: sql`greatest(${outbox.attempts} - 1, 0)`,
    })
    .where(and(inArray(outbox.id, [...ids]), eq(outbox.status, 'pending')))
    .returning({ id: outbox.id });
  return rows.length;
}

export async function markOutboxDelivered(tx: Tx, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(outbox)
    .set({ status: 'delivered' })
    .where(inArray(outbox.id, [...ids]));
}

/**
 * Retry later with exponential backoff (30 s, 60 s, ... capped at 1 h); dead after the budget.
 * Stores `errorCode` (a token; anything else is stored as `unknown`). Returns the outcome.
 */
export async function markOutboxFailed(
  tx: Tx,
  message: Pick<OutboxMessage, 'id' | 'attempts'>,
  errorCode = 'unknown',
): Promise<'retry' | 'dead'> {
  const code = OUTBOX_ERROR_CODE.test(errorCode) ? errorCode : 'unknown';
  if (message.attempts >= OUTBOX_MAX_ATTEMPTS) {
    await tx
      .update(outbox)
      .set({ status: 'dead', lastErrorCode: code })
      .where(eq(outbox.id, message.id));
    return 'dead';
  }
  const delay = Math.min(30 * 2 ** (message.attempts - 1), 3600);
  await tx
    .update(outbox)
    .set({ availableAt: sql`now() + make_interval(secs => ${delay})`, lastErrorCode: code })
    .where(eq(outbox.id, message.id));
  return 'retry';
}
