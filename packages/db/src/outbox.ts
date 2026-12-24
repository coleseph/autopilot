/**
 * Transactional outbox (T-107). Side effects of a state change are rows here,
 * written in the same transaction as the change; a drainer delivers them
 * afterwards (starts a durable workflow, sends a notification).
 *
 * Delivery is at-least-once with a lease: `claimOutbox` pushes `available_at`
 * forward instead of holding a lock across I/O, so a crashed drainer's rows
 * come back after the lease. Consumers dedupe on `idempotencyKey` (workflow
 * ids are the key), which makes the effect exactly-once. Handlers must stay idempotent by
 * that key: fencing (below) stops a stale claim from settling, not a slow handler from running.
 *
 * Every lease operation after the claim (extend, release, settle) is fenced on the claim's
 * `lease_id`; a stale claim's operations are no-ops and report that the lease was lost.
 */
import {
  OUTBOX_PAYLOADS,
  OUTBOX_PAYLOADS_WRITE,
  type OutboxPayload,
  type OutboxPayloadInput,
  type OutboxTopic,
  type TraceOrigin,
} from '@autopilot/contracts';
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
  /**
   * Fencing token of this claim (T-711). Extending, releasing and settling match it, so once
   * another worker re-claims the row (this lease ran out) this claim can no longer change it.
   */
  readonly leaseId: string;
}

/** What a lease operation needs: the row and the claim's fencing token. */
export type OutboxLease = Pick<OutboxMessage, 'id' | 'leaseId'>;

export const OUTBOX_LEASE_SECONDS = 300;
export const OUTBOX_MAX_ATTEMPTS = 8;

/**
 * Insert one message. Payload is validated (ids and enums only); a repeated key is a no-op.
 * Returns whether a new row was written. `trace` is required (T-805): its carrier is written to
 * `payload.trace`, so the workflow this row starts joins the trace of the work that queued it. A
 * caller never puts a carrier in the payload itself.
 */
export async function enqueueOutbox<T extends OutboxTopic>(
  tx: Tx,
  message: {
    userId: string;
    topic: T;
    payload: OutboxPayloadInput<T>;
    trace: TraceOrigin;
    idempotencyKey: string;
    /** Not claimable before this time (T-510 CO-21 held-notice summary). Absent means now. */
    availableAt?: Date;
  },
): Promise<boolean> {
  const payload: unknown = OUTBOX_PAYLOADS_WRITE[message.topic].parse({
    ...message.payload,
    trace: message.trace.carrier,
  });
  const rows = await tx
    .insert(outbox)
    .values({
      userId: message.userId,
      topic: message.topic,
      payload,
      idempotencyKey: message.idempotencyKey,
      status: 'pending',
      ...(message.availableAt === undefined ? {} : { availableAt: message.availableAt }),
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

function assertDelay(seconds: number): void {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600)
    throw new Error('delay must be 0..3600 seconds');
}

/** The row is still pending and still held by this claim. */
function owned(lease: OutboxLease) {
  return and(
    eq(outbox.id, lease.id),
    eq(outbox.leaseId, lease.leaseId),
    eq(outbox.status, 'pending'),
  );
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
      leaseId: sql`gen_random_uuid()`,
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
    if (parsed?.success !== true || row.idempotencyKey === null || row.leaseId === null) {
      const errorCode = schema === undefined ? 'unknown_topic' : 'invalid_payload';
      await tx
        .update(outbox)
        .set({ status: 'dead', lastErrorCode: errorCode, leaseId: null })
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
      leaseId: row.leaseId,
    });
  }
  return { messages, dead };
}

/**
 * Pushes a leased row's lease forward while its handler still runs (T-711), so a slow handler is
 * never re-leased and delivered twice. Returns false when this claim no longer holds the row
 * (settled, or re-claimed by another worker after the lease ran out): the lease is lost.
 */
export async function extendOutboxLease(
  tx: Tx,
  lease: OutboxLease,
  leaseSeconds = OUTBOX_LEASE_SECONDS,
): Promise<boolean> {
  assertLease(leaseSeconds);
  const rows = await tx
    .update(outbox)
    .set({ availableAt: sql`now() + make_interval(secs => ${leaseSeconds})` })
    .where(owned(lease))
    .returning({ id: outbox.id });
  return rows.length > 0;
}

/**
 * Hands leased rows back without running them (a per-topic or per-user limit was full): due again
 * after `delaySeconds`, and the claim does not count as an attempt. Only rows this claim still
 * holds are touched. Returns the rows released.
 */
export async function releaseOutbox(
  tx: Tx,
  leases: readonly OutboxLease[],
  delaySeconds = 1,
): Promise<number> {
  assertDelay(delaySeconds);
  let released = 0;
  for (const lease of leases) {
    const rows = await tx
      .update(outbox)
      .set({
        availableAt: sql`now() + make_interval(secs => ${delaySeconds})`,
        attempts: sql`greatest(${outbox.attempts} - 1, 0)`,
        leaseId: null,
      })
      .where(owned(lease))
      .returning({ id: outbox.id });
    released += rows.length;
  }
  return released;
}

/** Marks claimed rows delivered; rows whose claim was lost are left alone. Returns the count. */
export async function markOutboxDelivered(tx: Tx, leases: readonly OutboxLease[]): Promise<number> {
  let done = 0;
  for (const lease of leases) {
    const rows = await tx
      .update(outbox)
      .set({ status: 'delivered', leaseId: null })
      .where(owned(lease))
      .returning({ id: outbox.id });
    done += rows.length;
  }
  return done;
}

/**
 * Retry later with exponential backoff (30 s, 60 s, ... capped at 1 h); dead after the budget.
 * Stores `errorCode` (a token; anything else is stored as `unknown`). Returns the outcome, or
 * `lost` when this claim no longer holds the row (nothing is changed).
 */
export async function markOutboxFailed(
  tx: Tx,
  message: Pick<OutboxMessage, 'id' | 'attempts' | 'leaseId'>,
  errorCode = 'unknown',
): Promise<'retry' | 'dead' | 'lost'> {
  const code = OUTBOX_ERROR_CODE.test(errorCode) ? errorCode : 'unknown';
  if (message.attempts >= OUTBOX_MAX_ATTEMPTS) {
    const rows = await tx
      .update(outbox)
      .set({ status: 'dead', lastErrorCode: code, leaseId: null })
      .where(owned(message))
      .returning({ id: outbox.id });
    return rows.length > 0 ? 'dead' : 'lost';
  }
  const delay = Math.min(30 * 2 ** (message.attempts - 1), 3600);
  const rows = await tx
    .update(outbox)
    .set({
      availableAt: sql`now() + make_interval(secs => ${delay})`,
      lastErrorCode: code,
      leaseId: null,
    })
    .where(owned(message))
    .returning({ id: outbox.id });
  return rows.length > 0 ? 'retry' : 'lost';
}
