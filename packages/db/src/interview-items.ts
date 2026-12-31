/**
 * Interview action queue repository (T-506). One item per interview-request email, created by the
 * Gmail triage worker from values it extracted in memory (a verified scheduling link and a
 * reply-by date); no email text is stored. Reads and updates run in the caller's RLS transaction
 * and name the user, so a guessed id from another account matches nothing.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { enqueuePrepPack } from './prep-packs.js';
import { interviewItems } from './schema/coach.js';
import { interviewInvitations } from './schema/interview-invitations.js';
import { userSettings } from './schema/identity.js';
import type { Tx } from './tx.js';

export type InterviewStatus = 'to_schedule' | 'scheduled' | 'done' | 'dismissed';
export type InterviewProvider = 'calendly' | 'goodtime' | 'greenhouse' | 'other';

export interface InterviewItemRow {
  readonly id: string;
  readonly applicationId: string | null;
  readonly schedulingUrl: string | null;
  readonly provider: InterviewProvider | null;
  readonly senderVerified: boolean;
  readonly replyBy: Date | null;
  readonly scheduledAt: Date | null;
  readonly thankYouSentAt: Date | null;
  readonly status: InterviewStatus;
  readonly createdAt: Date;
  /** Set when the employer cancelled the calendar event (T-847); the item stays, marked. */
  readonly cancelledAt: Date | null;
}

export interface NewInterviewItem {
  readonly userId: string;
  readonly emailEventId: string;
  readonly applicationId: string | null;
  readonly schedulingUrl: string | null;
  readonly provider: InterviewProvider | null;
  readonly senderVerified: boolean;
  readonly replyBy: Date | null;
  /** Where the item came from (T-805): the prep pack it queues joins this trace. */
  readonly trace: TraceOrigin;
}

/**
 * Idempotent per email event: returns the new id, or null when the email already has an item. An
 * item with an application also enqueues `workflow.prep_pack` (T-601 design §2).
 */
export async function insertInterviewItem(tx: Tx, i: NewInterviewItem): Promise<string | null> {
  const rows = await tx
    .insert(interviewItems)
    .values({
      userId: i.userId,
      emailEventId: i.emailEventId,
      applicationId: i.applicationId,
      schedulingUrl: i.schedulingUrl,
      provider: i.provider,
      senderVerified: i.senderVerified,
      deadlineAt: i.replyBy,
      status: 'to_schedule',
    })
    .onConflictDoNothing()
    .returning({ id: interviewItems.id });
  const id = rows[0]?.id ?? null;
  // T-601: an item tied to an application gets a prep pack, in the same transaction.
  if (id !== null && i.applicationId !== null)
    await enqueuePrepPack(
      tx,
      {
        userId: i.userId,
        applicationId: i.applicationId,
        interviewItemId: id,
        stage: 'unknown',
        trace: i.trace,
      },
      'auto',
    );
  return id;
}

const columns = {
  id: interviewItems.id,
  applicationId: interviewItems.applicationId,
  schedulingUrl: interviewItems.schedulingUrl,
  provider: interviewItems.provider,
  senderVerified: interviewItems.senderVerified,
  replyBy: interviewItems.deadlineAt,
  scheduledAt: interviewItems.scheduledAt,
  thankYouSentAt: interviewItems.thankYouSentAt,
  status: interviewItems.status,
  createdAt: interviewItems.createdAt,
  cancelledAt: interviewItems.cancelledAt,
};

/** Open items, newest first. Dismissed and finished items are not listed. */
export async function listInterviewItems(
  tx: Tx,
  userId: string,
  page: { limit: number; offset: number } = { limit: 200, offset: 0 },
): Promise<InterviewItemRow[]> {
  const rows = await tx
    .select(columns)
    .from(interviewItems)
    .where(
      and(
        eq(interviewItems.userId, userId),
        sql`${interviewItems.status} in ('to_schedule','scheduled')`,
      ),
    )
    .orderBy(desc(interviewItems.createdAt), interviewItems.id)
    .limit(page.limit)
    .offset(page.offset);
  return rows as InterviewItemRow[];
}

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

export async function interviewItemOwned(tx: Tx, userId: string, id: string): Promise<boolean> {
  const rows = await tx
    .select({ id: interviewItems.id })
    .from(interviewItems)
    .where(and(eq(interviewItems.userId, userId), eq(interviewItems.id, id)))
    .limit(1);
  return rows.length > 0;
}

/** The user picked a time. Returns false when the item is not theirs or is closed. */
export async function markInterviewScheduled(
  tx: Tx,
  userId: string,
  id: string,
  scheduledAt: Date,
): Promise<boolean> {
  const rows = await tx
    .update(interviewItems)
    .set({ scheduledAt, status: 'scheduled' })
    .where(
      and(
        eq(interviewItems.userId, userId),
        eq(interviewItems.id, id),
        sql`${interviewItems.status} in ('to_schedule','scheduled')`,
      ),
    )
    .returning({ id: interviewItems.id });
  return rows.length > 0;
}

/** The user sent their thank-you note: the item is done. */
export async function markInterviewThankYouSent(
  tx: Tx,
  userId: string,
  id: string,
  at: Date,
): Promise<boolean> {
  const rows = await tx
    .update(interviewItems)
    .set({ thankYouSentAt: at, status: 'done' })
    .where(
      and(
        eq(interviewItems.userId, userId),
        eq(interviewItems.id, id),
        eq(interviewItems.status, 'scheduled'),
      ),
    )
    .returning({ id: interviewItems.id });
  return rows.length > 0;
}

export async function dismissInterviewItem(tx: Tx, userId: string, id: string): Promise<boolean> {
  const rows = await tx
    .update(interviewItems)
    .set({ status: 'dismissed' })
    .where(
      and(
        eq(interviewItems.userId, userId),
        eq(interviewItems.id, id),
        sql`${interviewItems.status} in ('to_schedule','scheduled')`,
      ),
    )
    .returning({ id: interviewItems.id });
  return rows.length > 0;
}

/** The person's saved IANA time zone (user_settings), or null when none is set (T-847). */
export async function userTimeZone(tx: Tx, userId: string): Promise<string | null> {
  const rows = await tx
    .select({ timezone: userSettings.timezone })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return rows[0]?.timezone ?? null;
}

export type LinkOutcome = 'linked' | 'not_found' | 'closed';

/**
 * T-847 AC 1: the person says which application an interview is for. The application must be
 * theirs (checked in SQL: a foreign key ignores RLS), and "not yours" and "does not exist" answer
 * the same. An open item can be linked again to correct a wrong match; each application starts its
 * prep pack once. A closed item is left alone.
 */
export async function linkInterviewItem(
  tx: Tx,
  userId: string,
  id: string,
  applicationId: string,
  trace: TraceOrigin,
): Promise<LinkOutcome> {
  const current = await tx
    .select({ status: interviewItems.status })
    .from(interviewItems)
    .where(and(eq(interviewItems.userId, userId), eq(interviewItems.id, id)))
    .limit(1);
  if (current[0] === undefined) return 'not_found';
  const owned = await tx.execute(
    sql`SELECT 1 FROM applications WHERE id = ${applicationId} AND user_id = ${userId}`,
  );
  if (owned.rows.length === 0) return 'not_found';
  if (current[0].status !== 'to_schedule' && current[0].status !== 'scheduled') return 'closed';
  // The status is checked again in the UPDATE itself, so a dismiss at the same moment wins.
  const moved = await tx
    .update(interviewItems)
    .set({ applicationId })
    .where(
      and(
        eq(interviewItems.userId, userId),
        eq(interviewItems.id, id),
        sql`${interviewItems.status} in ('to_schedule','scheduled')`,
      ),
    )
    .returning({ id: interviewItems.id });
  if (moved.length === 0) return 'closed';
  await enqueuePrepPack(
    tx,
    { userId, applicationId, interviewItemId: id, stage: 'unknown', trace },
    `link:${applicationId}`,
  );
  return 'linked';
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
