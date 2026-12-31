/**
 * Calendar invitations of interview items (T-847): one calendar event is one item; a moved or
 * cancelled invitation updates it only from an authenticated sender whose ORGANIZER matches the
 * first one (a salted keyed hash, never the address). Split from interview-items.ts for length.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { interviewItems } from './schema/coach.js';
import { interviewInvitations } from './schema/interview-invitations.js';
import type { Tx } from './tx.js';

/** What the calendar part of the latest invitation said about one item (T-847); no address, ever. */
export interface InvitationDetails {
  readonly endsAt: Date | null;
  readonly timeZone: string | null;
  readonly location: string | null;
  readonly meetingUrl: string | null;
  readonly format: 'video' | 'phone' | 'onsite' | null;
  readonly interviewers: readonly string[];
}

/** The stored invitation details of the person's own items, by item id (one query for a list). */
export async function listInvitationDetails(
  tx: Tx,
  userId: string,
  itemIds: readonly string[],
): Promise<ReadonlyMap<string, InvitationDetails>> {
  if (itemIds.length === 0) return new Map();
  const rows = await tx
    .select({
      itemId: interviewInvitations.interviewItemId,
      endsAt: interviewInvitations.endsAt,
      timeZone: interviewInvitations.timeZone,
      location: interviewInvitations.location,
      meetingUrl: interviewInvitations.meetingUrl,
      format: interviewInvitations.format,
      interviewers: interviewInvitations.interviewers,
    })
    .from(interviewInvitations)
    .where(
      and(
        eq(interviewInvitations.userId, userId),
        sql`${interviewInvitations.interviewItemId} in (${sql.join(
          itemIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      ),
    );
  return new Map(
    rows.map((r) => [
      r.itemId,
      {
        endsAt: r.endsAt,
        timeZone: r.timeZone,
        location: r.location,
        meetingUrl: r.meetingUrl,
        format: r.format as InvitationDetails['format'],
        interviewers: r.interviewers ?? [],
      },
    ]),
  );
}

/** What an invitation's calendar part said, already read and bounded by the inbox package (T-847). */
export interface InvitationFacts {
  readonly uid: string;
  readonly sequence: number;
  readonly cancelled: boolean;
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
  readonly timeZone: string | null;
  readonly location: string | null;
  readonly meetingUrl: string | null;
  readonly format: 'video' | 'phone' | 'onsite' | null;
  readonly interviewers: readonly string[];
  /** ORGANIZER address, in memory only: stored as a keyed hash, never as text. */
  readonly organizer: string | null;
  /** True only when the sender passed authentication (same rule as scheduling links). */
  readonly authenticated: boolean;
}

/** The item an earlier invitation for the same calendar event created, if the person has one. */
export async function findInvitationItem(
  tx: Tx,
  userId: string,
  icalUid: string,
): Promise<{ readonly itemId: string; readonly sequence: number } | null> {
  const rows = await tx
    .select({
      itemId: interviewInvitations.interviewItemId,
      sequence: interviewInvitations.sequence,
    })
    .from(interviewInvitations)
    .where(and(eq(interviewInvitations.userId, userId), eq(interviewInvitations.icalUid, icalUid)))
    .limit(1);
  return rows[0] ?? null;
}

export type InvitationOutcome = 'recorded' | 'cancelled' | 'stale' | 'rejected';

/**
 * T-847 AC 3: one calendar event is one item. A first invitation stores its details for `itemId`; a
 * moved one (same UID, same or higher sequence) replaces them and moves the item's time; a
 * cancellation marks the item cancelled; a lower sequence than stored is stale and changes
 * nothing. An item the person closed (done, dismissed) keeps its status. Never adds an item.
 */
export async function recordInvitation(
  tx: Tx,
  userId: string,
  itemId: string,
  inv: InvitationFacts,
): Promise<InvitationOutcome> {
  const gate = await organizerGate(tx, userId, inv);
  if (gate === null) return 'rejected';
  const stored = await storeInvitation(tx, userId, itemId, inv, gate.hash);
  if (stored === null) return 'stale';
  const open = sql`${interviewItems.status} in ('to_schedule','scheduled')`;
  if (inv.cancelled) {
    await tx
      .update(interviewItems)
      .set({ cancelledAt: sql`coalesce(${interviewItems.cancelledAt}, now())` })
      .where(and(eq(interviewItems.userId, userId), eq(interviewItems.id, stored)));
    return 'cancelled';
  }
  if (inv.startsAt !== null)
    await tx
      .update(interviewItems)
      .set({ scheduledAt: inv.startsAt, status: 'scheduled', cancelledAt: null })
      .where(and(eq(interviewItems.userId, userId), eq(interviewItems.id, stored), open));
  return 'recorded';
}

async function storeInvitation(
  tx: Tx,
  userId: string,
  itemId: string,
  inv: InvitationFacts,
  organizerHash: string | null,
): Promise<string | null> {
  const values = {
    userId,
    interviewItemId: itemId,
    icalUid: inv.uid,
    sequence: inv.sequence,
    endsAt: inv.endsAt,
    timeZone: inv.timeZone,
    location: inv.location,
    meetingUrl: inv.meetingUrl,
    format: inv.format,
    interviewers: [...inv.interviewers],
    organizerHash,
  };
  const stored = await tx
    .insert(interviewInvitations)
    .values(values)
    .onConflictDoUpdate({
      target: [interviewInvitations.userId, interviewInvitations.icalUid],
      set: {
        sequence: values.sequence,
        endsAt: values.endsAt,
        timeZone: values.timeZone,
        location: values.location,
        meetingUrl: values.meetingUrl,
        format: values.format,
        interviewers: values.interviewers,
      },
      setWhere: sql`${interviewInvitations.sequence} <= ${inv.sequence}`,
    })
    .returning({ itemId: interviewInvitations.interviewItemId });
  return stored[0]?.itemId ?? null;
}

/**
 * An invitation may move or cancel an existing item only when its sender is authenticated and its
 * ORGANIZER is the one the first invitation named (a keyed hash match). Anything else is dropped
 * whole: a forged cancel changes neither the item nor the stored sequence. Returns the hash to
 * keep (the stored one, or a new one for a first authenticated invitation), or null to reject.
 */
async function organizerGate(
  tx: Tx,
  userId: string,
  inv: InvitationFacts,
): Promise<{ readonly hash: string | null } | null> {
  const existing = await tx
    .select({ hash: interviewInvitations.organizerHash })
    .from(interviewInvitations)
    .where(and(eq(interviewInvitations.userId, userId), eq(interviewInvitations.icalUid, inv.uid)))
    .limit(1);
  const prior = existing[0];
  if (prior === undefined)
    return { hash: inv.authenticated ? organizerHashOf(inv.organizer) : null };
  return inv.authenticated && organizerMatches(prior.hash, inv.organizer)
    ? { hash: prior.hash }
    : null;
}

/** `salt$hmac`: the HMAC-SHA256 of the address under a random per-row key, hex. Never the address. */
function organizerHashOf(address: string | null): string | null {
  if (address === null) return null;
  const salt = randomBytes(16).toString('hex');
  return `${salt}$${createHmac('sha256', salt).update(address).digest('hex')}`;
}

function organizerMatches(stored: string | null, address: string | null): boolean {
  if (stored === null || address === null) return false;
  const [salt = '', mac = ''] = stored.split('$');
  const want = Buffer.from(mac, 'hex');
  const got = createHmac('sha256', salt).update(address).digest();
  return want.length === got.length && timingSafeEqual(want, got);
}
