/**
 * In-memory events source for browser tests only: two events, one full, so register, add to
 * calendar, cancel and the full refusal can be exercised without the API or a database.
 */
import type { EventView } from '@autopilot/contracts';
import type { EventsSource } from './source.js';

const ok = <T>(value: T) => Promise.resolve({ ok: true as const, value });
const gone = Promise.resolve({ ok: false as const, reason: 'not_found' as const });

const BASE: EventView = {
  id: '018f0000-0000-7000-8000-00000000e001',
  kind: 'info_session',
  place: 'online',
  access: 'open',
  title: 'Spring info session',
  text: 'Meet the team and ask what the work is like.',
  address: null,
  timeZone: 'America/New_York',
  viewerTimeZone: 'Europe/London',
  startsAt: '2099-03-15T17:00:00.000Z',
  endsAt: '2099-03-15T18:00:00.000Z',
  capacity: 100,
  ended: false,
  registration: null,
};

export const FULL_EVENT_ID = '018f0000-0000-7000-8000-00000000e002';

export function createFixtureEventsSource(): EventsSource {
  const events: EventView[] = [
    { ...BASE },
    { ...BASE, id: FULL_EVENT_ID, title: 'Campus fair', kind: 'fair', capacity: 1 },
  ];
  const find = (id: string) => events.find((e) => e.id === id);
  return {
    list: () => ok(events.map((e) => ({ ...e }))),
    get: (id) => {
      const e = find(id);
      return e === undefined ? gone : ok({ ...e });
    },
    register: (id) => {
      const e = find(id);
      if (e === undefined) return gone;
      if (e.id === FULL_EVENT_ID)
        return Promise.resolve({ ok: false as const, reason: 'limit_reached' as const });
      e.registration = { id: '018f0000-0000-7000-8000-00000000f001', state: 'registered' };
      return ok({ ...e });
    },
    cancel: (id) => {
      const e = find(id);
      if (e === undefined) return gone;
      e.registration = null;
      return ok(true as const);
    },
    calendar: (id) => {
      const e = find(id);
      if (e?.registration == null) return gone;
      return ok({
        filename: 'event.ics',
        ics: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n',
        googleUrl: 'https://calendar.google.com/calendar/render?action=TEMPLATE',
      });
    },
  };
}
