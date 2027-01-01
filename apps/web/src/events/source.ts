/**
 * Where the event screens get and change their data (T-837). Production calls the API with the
 * visitor's own cookies. Browser tests register a fixture source (e2e-sources.ts). When the API
 * cannot be reached the page shows an error state, never invented data.
 */
import type { EventView } from '@autopilot/contracts';
import {
  cancelEventRegistration,
  loadEvent,
  loadEventCalendar,
  loadEvents,
  registerForEvent,
} from '../lib/events-api.js';
import type { Outcome } from '../lib/support-api.js';
import { serverDeps } from '../lib/server-api.js';

export interface EventsSource {
  list(): Promise<Outcome<readonly EventView[]>>;
  get(eventId: string): Promise<Outcome<EventView>>;
  register(eventId: string): Promise<Outcome<EventView>>;
  cancel(eventId: string): Promise<Outcome<true>>;
  calendar(eventId: string): Promise<Outcome<{ filename: string; ics: string; googleUrl: string }>>;
}

const KEY = Symbol.for('autopilot.web.eventsSource');
type Holder = { [KEY]?: EventsSource };

export function registerEventsSource(source: EventsSource): void {
  (globalThis as Holder)[KEY] = source;
}

const apiSource: EventsSource = {
  list: async () => loadEvents(await serverDeps()),
  get: async (id) => loadEvent(await serverDeps(), id),
  register: async (id) => registerForEvent(await serverDeps(), id),
  cancel: async (id) => cancelEventRegistration(await serverDeps(), id),
  calendar: async (id) => loadEventCalendar(await serverDeps(), id),
};

export function getEventsSource(): EventsSource {
  return (globalThis as Holder)[KEY] ?? apiSource;
}
