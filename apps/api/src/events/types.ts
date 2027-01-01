import type { EventView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface EventCalendar {
  readonly filename: string;
  readonly ics: string;
  readonly googleUrl: string;
}

/** The seam the event routes use (T-837 part 2); tests inject a fake. Every call runs in the user's RLS transaction. */
export interface EventsService {
  list(tx: UserTx): Promise<readonly EventView[]>;
  get(tx: UserTx, eventId: string): Promise<EventView>;
  register(tx: UserTx, userId: string, eventId: string): Promise<EventView>;
  cancel(tx: UserTx, userId: string, eventId: string): Promise<void>;
  calendar(tx: UserTx, eventId: string): Promise<EventCalendar>;
}
