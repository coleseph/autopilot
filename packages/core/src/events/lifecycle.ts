/**
 * The event life cycle (docs/design/T-835.md section 2.1): a pure reducer. The database holds the
 * same table in event_move_allowed() and two definers are the only writers of events.status;
 * events-lifecycle.int.test.ts runs both over every pair of states and actors.
 *
 * Staff moves (held to published or draft, cancelling a live event) come with T-836 and the staff
 * console; until then no actor may make them.
 */

export const EVENT_STATES = [
  'draft',
  'checking',
  'published',
  'live',
  'ended',
  'reported',
  'held',
  'cancelled',
] as const;
export type EventState = (typeof EVENT_STATES)[number];

/** Who moves an event: the host's owner or recruiter, or the sweep in the listing worker. */
export const EVENT_ACTORS = ['host', 'worker'] as const;
export type EventActor = (typeof EVENT_ACTORS)[number];

const MOVES: Readonly<
  Record<EventActor, Readonly<Partial<Record<EventState, readonly EventState[]>>>>
> = {
  host: {
    draft: ['checking', 'cancelled'],
    checking: ['cancelled'],
    held: ['cancelled'],
    published: ['cancelled'],
    live: ['ended'],
  },
  worker: {
    checking: ['published', 'held'],
    published: ['live', 'held'],
    live: ['ended'],
    ended: ['reported'],
  },
};

/** The states an event may go to from `from`, when `actor` moves it. */
export function nextEventStates(from: EventState, actor: EventActor): readonly EventState[] {
  return MOVES[actor][from] ?? [];
}

export function canMoveEvent(from: EventState, to: EventState, actor: EventActor): boolean {
  return nextEventStates(from, actor).includes(to);
}

/** A hold or a cancel always carries a reason code, so the people it touches can be told why. */
export function moveNeedsReason(to: EventState): boolean {
  return to === 'held' || to === 'cancelled';
}

/** People may register while the event is published or live and it is not over. */
export function acceptsRegistrations(state: EventState): boolean {
  return state === 'published' || state === 'live';
}
