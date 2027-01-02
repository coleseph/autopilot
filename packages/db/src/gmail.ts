/**
 * Gmail integration storage (T-504). Rows hold ids, categories and ciphertext only: no subject,
 * body or sender address is ever written (TM-INB-02). Cross-user questions go through the
 * SECURITY DEFINER functions in migration 0020 and return a count or user ids, never rows.
 */
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Ciphertext } from '@autopilot/crypto';
import { interviewItems } from './schema/coach.js';
import { emailEvents, gmailConnections, undoLog } from './schema/inbox.js';
import type { Tx } from './tx.js';
import { EMAIL_OUTCOME_UNDO_ACTION } from './email-outcomes.js';

export type GmailMode = 'dry_run' | 'active';
export type GmailStatus = 'active' | 'revoked' | 'disconnecting' | 'error';

export interface GmailConnectionRow {
  readonly id: string;
  readonly userId: string;
  readonly email: string;
  readonly encRefreshToken: Ciphertext | null;
  readonly scopes: readonly string[];
  readonly historyCursor: string | null;
  readonly watchExpiresAt: Date | null;
  readonly lastSyncAt: Date | null;
  readonly lastPushAt: Date | null;
  readonly mode: GmailMode;
  readonly status: GmailStatus;
  readonly createdAt: Date;
}

/**
 * T-1018: takes one place of the lifetime Gmail limit for a new connection, or answers false when `cap`
 * places are used. The count includes everyone who ever connected, not only those connected now. Call it
 * after `lockGmailConnects`, in the transaction that inserts the connection.
 */
export async function admitGmailConnection(
  tx: Tx,
  connectionId: string,
  cap: number,
): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`SELECT app_gmail_ledger_admit(${connectionId}::uuid, ${cap}::integer) AS ok`,
  );
  return res.rows[0]?.ok === true;
}

/** Which user, if any, has connected this mailbox address (case-insensitive). */
export async function gmailMailboxOwner(tx: Tx, email: string): Promise<string | null> {
  const res = await tx.execute<{ id: string | null }>(
    sql`SELECT app_gmail_mailbox_owner(${email}) AS id`,
  );
  return res.rows[0]?.id ?? null;
}

/**
 * Serialises connects for the transaction, so the cap and the one-mailbox rule are checked and
 * written atomically (two concurrent connects cannot both take the 100th slot).
 */
export async function lockGmailConnects(tx: Tx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('gmail_connections.connect'))`);
}

/** Users whose connection is due a polling sync or a watch renewal (scope gmail_scheduler). */
export async function gmailDueSyncs(
  tx: Tx,
  staleSeconds: number,
  limit: number,
): Promise<string[]> {
  const res = await tx.execute<{ id: string }>(
    sql`SELECT app_gmail_due_syncs(${staleSeconds}::integer, ${limit}::integer) AS id`,
  );
  return res.rows.map((r) => r.id);
}

export async function insertGmailConnection(
  tx: Tx,
  row: {
    id: string;
    userId: string;
    email: string;
    encRefreshToken: Ciphertext;
    scopes: readonly string[];
    historyCursor: string;
  },
): Promise<void> {
  await tx.insert(gmailConnections).values({
    id: row.id,
    userId: row.userId,
    email: row.email.toLowerCase(),
    encRefreshToken: row.encRefreshToken,
    scopes: [...row.scopes],
    historyCursor: row.historyCursor,
    mode: 'dry_run',
    status: 'active',
  });
}

export async function getGmailConnection(
  tx: Tx,
  userId: string,
): Promise<GmailConnectionRow | null> {
  const rows = await tx
    .select({
      id: gmailConnections.id,
      userId: gmailConnections.userId,
      email: gmailConnections.email,
      encRefreshToken: gmailConnections.encRefreshToken,
      scopes: gmailConnections.scopes,
      historyCursor: gmailConnections.historyCursor,
      watchExpiresAt: gmailConnections.watchExpiresAt,
      lastSyncAt: gmailConnections.lastSyncAt,
      lastPushAt: gmailConnections.lastPushAt,
      mode: gmailConnections.mode,
      status: gmailConnections.status,
      createdAt: gmailConnections.createdAt,
    })
    .from(gmailConnections)
    .where(eq(gmailConnections.userId, userId))
    .limit(1);
  const r = rows[0];
  if (r === undefined) return null;
  return {
    ...r,
    scopes: r.scopes ?? [],
    mode: r.mode === 'active' ? 'active' : 'dry_run',
    status:
      r.status === 'active' || r.status === 'revoked' || r.status === 'disconnecting'
        ? r.status
        : 'error',
  };
}

export async function updateGmailConnection(
  tx: Tx,
  userId: string,
  patch: Partial<{
    historyCursor: string;
    watchExpiresAt: Date;
    lastSyncAt: Date;
    lastPushAt: Date;
    mode: GmailMode;
    status: GmailStatus;
    revokedAt: Date;
  }>,
): Promise<void> {
  await tx
    .update(gmailConnections)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(gmailConnections.userId, userId));
}

/** Purges everything derived from the mailbox (AC 3): undo log, events and the connection row. */
export async function deleteGmailData(tx: Tx, userId: string): Promise<void> {
  // Only what was read from the mailbox: mail that came to an address of ours stays (T-1014).
  const mailbox = and(eq(emailEvents.userId, userId), eq(emailEvents.source, 'gmail'));
  const events = tx.select({ id: emailEvents.id }).from(emailEvents).where(mailbox);
  await tx
    .delete(undoLog)
    .where(and(eq(undoLog.userId, userId), inArray(undoLog.emailEventId, events)));
  // Interview items made from mailbox events go with them (they reference email_events).
  await tx
    .delete(interviewItems)
    .where(and(eq(interviewItems.userId, userId), inArray(interviewItems.emailEventId, events)));
  await tx.delete(emailEvents).where(mailbox);
  await tx.delete(gmailConnections).where(eq(gmailConnections.userId, userId));
}

export async function hasEmailEvent(
  tx: Tx,
  userId: string,
  gmailMessageId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: emailEvents.id })
    .from(emailEvents)
    .where(and(eq(emailEvents.userId, userId), eq(emailEvents.gmailMessageId, gmailMessageId)))
    .limit(1);
  return rows.length > 0;
}

export interface EmailEventInsert {
  readonly userId: string;
  readonly gmailMessageId: string;
  readonly gmailThreadId: string;
  readonly senderDomain: string | null;
  readonly category: string;
  readonly confidence: number;
  readonly method: 'rule' | 'model' | null;
  readonly actionTaken: 'none' | 'label' | 'label_archive';
  readonly dryRun: boolean;
  readonly receivedAt: Date | null;
}

/** Records one triaged message; returns its id, or null when it was already recorded. */
export async function insertEmailEvent(tx: Tx, e: EmailEventInsert): Promise<string | null> {
  const rows = await tx
    .insert(emailEvents)
    .values({ ...e })
    .onConflictDoNothing({ target: [emailEvents.userId, emailEvents.gmailMessageId] })
    .returning({ id: emailEvents.id });
  return rows[0]?.id ?? null;
}

export async function insertUndoEntry(
  tx: Tx,
  u: {
    userId: string;
    emailEventId: string;
    action: string;
    labelsBefore: readonly string[];
    labelsAfter: readonly string[];
    expiresAt: Date;
  },
): Promise<void> {
  await tx.insert(undoLog).values({
    userId: u.userId,
    emailEventId: u.emailEventId,
    action: u.action,
    labelsBefore: [...u.labelsBefore],
    labelsAfter: [...u.labelsAfter],
    expiresAt: u.expiresAt,
  });
}

export interface EmailActivityRow {
  readonly id: string;
  readonly senderDomain: string | null;
  readonly category: string | null;
  readonly confidence: number | null;
  readonly method: string | null;
  readonly actionTaken: string | null;
  readonly dryRun: boolean;
  readonly receivedAt: Date | null;
  readonly createdAt: Date;
  readonly undoneAt: Date | null;
  readonly undoExpiresAt: Date | null;
}

/** The user-visible activity log, newest first. */
export async function listEmailActivity(
  tx: Tx,
  userId: string,
  limit: number,
): Promise<EmailActivityRow[]> {
  return (
    tx
      .select({
        id: emailEvents.id,
        senderDomain: emailEvents.senderDomain,
        category: emailEvents.category,
        confidence: emailEvents.confidence,
        method: emailEvents.method,
        actionTaken: emailEvents.actionTaken,
        dryRun: emailEvents.dryRun,
        receivedAt: emailEvents.receivedAt,
        createdAt: emailEvents.createdAt,
        undoneAt: undoLog.undoneAt,
        undoExpiresAt: undoLog.expiresAt,
      })
      .from(emailEvents)
      // One row per email: the label undo row (an email-outcome row rides on the same undo).
      .leftJoin(
        undoLog,
        and(
          eq(undoLog.emailEventId, emailEvents.id),
          ne(undoLog.action, EMAIL_OUTCOME_UNDO_ACTION),
        ),
      )
      .where(and(eq(emailEvents.userId, userId), eq(emailEvents.source, 'gmail')))
      .orderBy(desc(emailEvents.createdAt))
      .limit(Math.min(Math.max(limit, 1), 200))
  );
}

export interface UndoTarget {
  readonly undoId: string;
  readonly gmailMessageId: string;
  readonly labelsBefore: readonly string[];
  readonly labelsAfter: readonly string[];
  readonly expiresAt: Date;
  readonly undoneAt: Date | null;
}

/** The undo entry for one of the user's events, locked for update. */
export async function getUndoTarget(
  tx: Tx,
  userId: string,
  emailEventId: string,
): Promise<UndoTarget | null> {
  const rows = await tx
    .select({
      undoId: undoLog.id,
      gmailMessageId: emailEvents.gmailMessageId,
      labelsBefore: undoLog.labelsBefore,
      labelsAfter: undoLog.labelsAfter,
      expiresAt: undoLog.expiresAt,
      undoneAt: undoLog.undoneAt,
    })
    .from(undoLog)
    .innerJoin(emailEvents, eq(undoLog.emailEventId, emailEvents.id))
    .where(
      and(
        eq(undoLog.userId, userId),
        eq(undoLog.emailEventId, emailEventId),
        // T-728: an email-outcome undo row is not a label change (see undoEmailOutcome).
        ne(undoLog.action, EMAIL_OUTCOME_UNDO_ACTION),
      ),
    )
    .limit(1)
    .for('update', { of: undoLog });
  const r = rows[0];
  if (r === undefined || r.gmailMessageId === null) return null;
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  return {
    undoId: r.undoId,
    gmailMessageId: r.gmailMessageId,
    labelsBefore: strings(r.labelsBefore),
    labelsAfter: strings(r.labelsAfter),
    expiresAt: r.expiresAt,
    undoneAt: r.undoneAt,
  };
}

export async function markUndone(tx: Tx, userId: string, undoId: string, at: Date): Promise<void> {
  await tx
    .update(undoLog)
    .set({ undoneAt: at, updatedAt: at })
    .where(and(eq(undoLog.userId, userId), eq(undoLog.id, undoId)));
}
