/**
 * T-837 part 2 (docs/design/T-835.md 4.1): what a candidate reads of events and how they register
 * and cancel. Reads go through the app role's column grants and the `events_candidate` policy;
 * registering and cancelling are the two definer functions of migration 0176.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface EventSummary {
  readonly id: string;
  readonly kind: string;
  readonly place: string;
  readonly access: string;
  readonly status: string;
  readonly title: string;
  readonly text: string;
  readonly address: string | null;
  readonly timeZone: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly capacity: number;
  /** Seconds since the epoch of the last change: the calendar file's SEQUENCE. */
  readonly revision: number;
  readonly registration: { readonly id: string; readonly state: string } | null;
}

type Row = {
  id: string;
  kind: string;
  place: string;
  access: string;
  status: string;
  title: string;
  text: string;
  address: string | null;
  time_zone: string;
  starts_at: string;
  ends_at: string;
  capacity: number;
  revision: string;
  reg_id: string | null;
  reg_state: string | null;
};

const SELECT = sql`
  SELECT e.id, e.kind, e.place, e.access, e.status, e.title, e.text, e.address, e.time_zone,
         e.starts_at, e.ends_at, e.capacity, floor(extract(epoch FROM e.updated_at))::text AS revision,
         r.id AS reg_id, r.state AS reg_state
    FROM events e
    LEFT JOIN event_registrations r ON r.event_id = e.id AND r.user_id = app_current_user_id()`;

const toSummary = (r: Row): EventSummary => ({
  id: r.id,
  kind: r.kind,
  place: r.place,
  access: r.access,
  status: r.status,
  title: r.title,
  text: r.text,
  address: r.address,
  timeZone: r.time_zone,
  startsAt: new Date(r.starts_at),
  endsAt: new Date(r.ends_at),
  capacity: r.capacity,
  revision: Number(r.revision),
  registration: r.reg_id === null ? null : { id: r.reg_id, state: r.reg_state ?? 'registered' },
});

export const EVENTS_PAGE = 50;

/** Upcoming and live events the person may see, soonest first, with their own registration. */
export async function listEventsForCandidate(tx: Tx): Promise<readonly EventSummary[]> {
  const res = await tx.execute<Row>(sql`${SELECT}
    WHERE e.ends_at > now() AND e.status IN ('published', 'live')
    ORDER BY e.starts_at, e.id LIMIT ${EVENTS_PAGE}`);
  return res.rows.map(toSummary);
}

/** One event the person may see, or null (the policy hides drafts, test events and other people's invitations). */
export async function getEventForCandidate(tx: Tx, id: string): Promise<EventSummary | null> {
  const res = await tx.execute<Row>(sql`${SELECT} WHERE e.id = ${id}::uuid`);
  const row = res.rows[0];
  return row === undefined ? null : toSummary(row);
}

/** The reasons a registration is refused, from the definer's exception messages. */
type RegisterRefusal = 'not_found' | 'needs_access' | 'event_over' | 'event_full';

export class EventRegisterError extends Error {
  constructor(readonly refusal: RegisterRefusal) {
    super(refusal);
  }
}

function refusalOf(e: unknown): RegisterRefusal | null {
  const msg = (e as { cause?: { message?: string }; message?: string }).cause?.message ?? '';
  const own = (e as { message?: string }).message ?? '';
  const text = `${msg} ${own}`;
  if (text.includes('needs_access')) return 'needs_access';
  if (text.includes('event_over')) return 'event_over';
  if (text.includes('event_full')) return 'event_full';
  if (text.includes('no such event')) return 'not_found';
  return null;
}

/** Registers the current user for an open event; returns the registration id (the same one again if already in). */
export async function registerForEvent(tx: Tx, eventId: string): Promise<string> {
  try {
    const res = await tx.execute<{ id: string }>(
      sql`SELECT event_register(${eventId}::uuid) AS id`,
    );
    const id = res.rows[0]?.id;
    if (id === undefined) throw new EventRegisterError('not_found');
    return id;
  } catch (e) {
    const r = refusalOf(e);
    if (r !== null) throw new EventRegisterError(r);
    throw e;
  }
}

/** Cancels the current user's registration and bookings at the event; false when there was none to cancel. */
export async function cancelEventRegistration(tx: Tx, eventId: string): Promise<boolean> {
  const res = await tx.execute<{ done: boolean }>(
    sql`SELECT event_cancel_registration(${eventId}::uuid) AS done`,
  );
  return res.rows[0]?.done === true;
}

/** Audit row for a registration or a cancel: ids and a fixed reason only (T-837 part 2). */
export async function auditEventAction(
  tx: Tx,
  userId: string,
  action:
    | 'event.registered'
    | 'event.cancelled'
    | 'event.booked'
    | 'event.booking_cancelled'
    | 'event.waitlist_joined'
    | 'event.waitlist_left'
    | 'event.offer_taken',
  targetId: string,
  traceId: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason, trace_id)
    VALUES (${userId}, ${`user:${userId}`}, ${action}, 'event', ${targetId}, 'user_request', ${traceId})`);
}
