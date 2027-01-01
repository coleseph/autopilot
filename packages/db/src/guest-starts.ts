/**
 * Storage of the start chat's visitors (T-863 D3, D4). The caller seals and opens the state; this file
 * never sees a key. Every function here runs inside `withGuestTx`, so the row is always the visitor's
 * own, except the last two, which run in the worker under `guest_sweep` or `guest_restore` and
 * cannot read what was said.
 */
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Ciphertext } from '@autopilot/crypto';
import { guestStarts } from './schema/guest.js';
import type { Tx } from './tx.js';

export * from './claim.js';

export interface GuestRow {
  readonly encState: Ciphertext;
  readonly noticeVersion: number;
  readonly resumeNoticeVersion: number | null;
  readonly fileId: string | null;
  /** What `updateGuestStart` compares: `updated_at`, to the microsecond. */
  readonly version: string;
}

/** False when this guest already has a row: another request stored the first fact. */
export async function insertGuestStart(
  tx: Tx,
  row: { readonly id: string; readonly encState: Ciphertext; readonly noticeVersion: number },
): Promise<boolean> {
  const res = await tx
    .insert(guestStarts)
    .values(row)
    .onConflictDoNothing({ target: guestStarts.id });
  return res.rowCount === 1;
}

export async function loadGuestStart(tx: Tx, id: string): Promise<GuestRow | null> {
  const [row] = await tx
    .select({
      encState: guestStarts.encState,
      noticeVersion: guestStarts.noticeVersion,
      resumeNoticeVersion: guestStarts.resumeNoticeVersion,
      fileId: guestStarts.fileId,
      version: sql<string>`${guestStarts.updatedAt}::text`,
    })
    .from(guestStarts)
    .where(eq(guestStarts.id, id));
  return row ?? null;
}

export interface GuestChange {
  readonly encState?: Ciphertext;
  readonly noticeVersion?: number;
  readonly resumeNoticeVersion?: number;
  readonly fileId?: string | null;
}

/**
 * Writes only if nobody else has since `version` was read; false means read again. A new key (a rotation that
 * reseals the state) goes through here too, so a fact sealed under the old key can never land after it.
 */
export async function updateGuestStart(
  tx: Tx,
  id: string,
  version: string,
  change: GuestChange,
): Promise<boolean> {
  const res = await tx
    .update(guestStarts)
    .set({ ...change, lastSeenAt: sql`now()` })
    .where(and(eq(guestStarts.id, id), sql`${guestStarts.updatedAt} = ${version}::timestamptz`));
  return res.rowCount === 1;
}

/** How far `last_seen_at` may lag behind the visitor; the sweep's policy allows for it. */
export const GUEST_SEEN_LAG = '5 minutes';

/** Moves the 24 hours, at most once per `GUEST_SEEN_LAG`. True when it moved. */
export async function touchGuestStart(tx: Tx, id: string): Promise<boolean> {
  const res = await tx
    .update(guestStarts)
    .set({ lastSeenAt: sql`now()` })
    .where(
      and(
        eq(guestStarts.id, id),
        lt(guestStarts.lastSeenAt, sql`now() - ${GUEST_SEEN_LAG}::interval`),
      ),
    );
  return res.rowCount === 1;
}

/** Hands the row to the next sweep, before the objects are deleted: if that fails, it is retried. */
export async function expireGuestStart(
  tx: Tx,
  id: string,
): Promise<{ fileId: string | null } | null> {
  const [row] = await tx
    .update(guestStarts)
    .set({ lastSeenAt: sql`now() - interval '25 hours'` })
    .where(eq(guestStarts.id, id))
    .returning({ fileId: guestStarts.fileId });
  return row ?? null;
}

/** Removes the row and gives what was in it: the claim's lock, since a second one then finds nothing (T-869). */
export async function takeGuestStart(tx: Tx, id: string): Promise<GuestRow | null> {
  const [row] = await tx
    .delete(guestStarts)
    .where(eq(guestStarts.id, id))
    .returning({
      encState: guestStarts.encState,
      noticeVersion: guestStarts.noticeVersion,
      resumeNoticeVersion: guestStarts.resumeNoticeVersion,
      fileId: guestStarts.fileId,
      version: sql<string>`${guestStarts.updatedAt}::text`,
    });
  return row ?? null;
}

export async function deleteGuestStart(tx: Tx, id: string): Promise<boolean> {
  const res = await tx.delete(guestStarts).where(eq(guestStarts.id, id));
  return res.rowCount === 1;
}

export interface GuestToDrop {
  readonly id: string;
  readonly fileId: string | null;
}

/** Worker, `guest_sweep` or `guest_restore`: the rows that scope may see, idle longest first. */
export async function listGuestsToDrop(tx: Tx, limit: number): Promise<GuestToDrop[]> {
  return tx
    .select({ id: guestStarts.id, fileId: guestStarts.fileId })
    .from(guestStarts)
    .orderBy(guestStarts.lastSeenAt, guestStarts.id)
    .limit(limit);
}

/** Worker, same scopes. A row whose visitor came back after the listing is no longer visible. */
export async function dropGuests(tx: Tx, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const res = await tx.delete(guestStarts).where(inArray(guestStarts.id, [...ids]));
  return res.rowCount ?? 0;
}
