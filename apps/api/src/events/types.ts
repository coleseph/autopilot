import type { EventSlotView, EventView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

interface EventCalendar {
  readonly filename: string;
  readonly ics: string;
  readonly googleUrl: string;
}

/** The seam the event routes use (T-837 part 2); tests inject a fake. Every call runs in the user's RLS transaction. */
export interface EventsService {
  list(tx: UserTx, userId: string): Promise<readonly EventView[]>;
  get(tx: UserTx, userId: string, eventId: string): Promise<EventView>;
  register(tx: UserTx, userId: string, eventId: string): Promise<EventView>;
  cancel(tx: UserTx, userId: string, eventId: string): Promise<void>;
  calendar(tx: UserTx, eventId: string): Promise<EventCalendar>;
  slots(tx: UserTx, eventId: string): Promise<readonly EventSlotView[]>;
  book(tx: UserTx, userId: string, slotId: string): Promise<string>;
  unbook(tx: UserTx, userId: string, bookingId: string): Promise<void>;
  waitlistJoin(tx: UserTx, userId: string, slotId: string): Promise<string>;
  waitlistLeave(tx: UserTx, userId: string, entryId: string): Promise<void>;
  /** The booking id, or null when the offer had run out. */
  waitlistTake(tx: UserTx, userId: string, entryId: string): Promise<string | null>;
}
