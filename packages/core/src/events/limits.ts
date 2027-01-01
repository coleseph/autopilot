/**
 * Event sizes and grid limits (docs/design/T-835.md section 1). Reviewed constants, starting values
 * and not measurements; the database checks the same numbers (events_capacity_ck and the grid
 * checks in migration 0148), and events-lifecycle.int.test.ts compares the two. The online
 * session limit stays under the Chime SDK quota of 250 attendees in a meeting.
 */

export const EVENT_KINDS = ['fair', 'info_session', 'panel', 'coffee_chats', 'meetup'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const EVENT_PLACES = ['online', 'in_person', 'both'] as const;
export type EventPlace = (typeof EVENT_PLACES)[number];

export const EVENT_ACCESS = ['open', 'school_email', 'invitation'] as const;
export type EventAccess = (typeof EVENT_ACCESS)[number];

/** Organisation kinds. `school` and `student_org` host and join events; neither posts a job. */
export const ORG_KINDS = ['employer', 'school', 'student_org'] as const;
export type OrgKind = (typeof ORG_KINDS)[number];

interface Size {
  readonly attendees: number;
  readonly orgs: number;
}

const SIZES: Readonly<Record<EventKind, { readonly online: Size; readonly inPerson: Size }>> = {
  fair: { online: { attendees: 400, orgs: 20 }, inPerson: { attendees: 5000, orgs: 200 } },
  info_session: { online: { attendees: 200, orgs: 1 }, inPerson: { attendees: 1000, orgs: 1 } },
  panel: { online: { attendees: 200, orgs: 10 }, inPerson: { attendees: 1000, orgs: 10 } },
  coffee_chats: { online: { attendees: 400, orgs: 20 }, inPerson: { attendees: 400, orgs: 20 } },
  meetup: { online: { attendees: 200, orgs: 20 }, inPerson: { attendees: 1000, orgs: 50 } },
};

/**
 * The largest size of an event of this kind. An event held in a room, or in a room and online, may
 * take the in-person size; a purely online one takes the online size.
 */
export function eventLimits(kind: EventKind, place: EventPlace): Size {
  const sizes = SIZES[kind];
  return place === 'online' ? sizes.online : sizes.inPerson;
}

/** Slot grid: minutes a talk lasts and minutes between talks (events_grid_ck). */
export const SLOT_MINUTES = { min: 5, max: 60, default: 10 } as const;
export const BUFFER_MINUTES = { min: 0, max: 30, default: 2 } as const;

/** A table session seats at most this many people (event_sessions_capacity_ck). */
export const TABLE_SEATS_MAX = 6;
/** Other sessions seat at most this many (event_sessions_capacity_ck). */
export const SESSION_SEATS_MAX = 1000;

/** Text lengths (the check constraints of migration 0148). */
export const EVENT_TITLE_MAX = 200;
export const EVENT_TEXT_MAX = 20_000;
export const EVENT_ADDRESS_MAX = 500;
