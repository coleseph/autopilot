/**
 * In-memory events source for browser tests only: two events, one full, so register, add to
 * calendar, cancel and the full refusal can be exercised without the API or a database.
 */
import type { EventSlotView, EventView } from '@autopilot/contracts';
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
/** A fair with three slots: one free, one taken by someone else, one free. */
export const FAIR_EVENT_ID = '018f0000-0000-7000-8000-00000000e003';
export const SLOT_FREE = '018f0000-0000-7000-8000-0000000051e1';
export const SLOT_TAKEN = '018f0000-0000-7000-8000-0000000051e2';

const slotRow = (
  slotId: string,
  minutes: number,
  employer: string,
  status: EventSlotView['status'],
): EventSlotView => ({
  slotId,
  startsAt: `2099-03-15T17:${String(minutes).padStart(2, '0')}:00.000Z`,
  employer,
  status,
  bookingId: null,
  entryId: null,
});

/** The slot half of the fixture: one fair with a free, a taken and a free slot. */
function createSlotFixtures(
  mayList: (eventId: string) => boolean,
): Pick<EventsSource, 'slots' | 'change'> {
  const slots: EventSlotView[] = [
    slotRow(SLOT_FREE, 0, 'Acme', 'open'),
    slotRow(SLOT_TAKEN, 12, 'Initech', 'full'),
    slotRow('018f0000-0000-7000-8000-0000000051e3', 24, 'Globex', 'open'),
  ];
  const slot = (id: string) =>
    slots.find((x) => x.slotId === id || x.bookingId === id || x.entryId === id);
  return {
    slots: (id) => ok(mayList(id) ? slots.map((x) => ({ ...x })) : []),
    change: (_id, intent, ref) => {
      const x = slot(ref);
      if (x === undefined) return gone;
      const refuse = Promise.resolve({ ok: false as const, reason: 'limit_reached' as const });
      if (intent === 'book' && x.status === 'open')
        Object.assign(x, { status: 'mine', bookingId: '018f0000-0000-7000-8000-0000000b00c1' });
      else if (intent === 'unbook' && x.status === 'mine')
        Object.assign(x, { status: 'open', bookingId: null });
      else if (intent === 'join' && x.status === 'full')
        Object.assign(x, { status: 'waiting', entryId: '018f0000-0000-7000-8000-0000000b00d1' });
      else if (intent === 'leave' && (x.status === 'waiting' || x.status === 'my_offer'))
        Object.assign(x, { status: 'full', entryId: null });
      else if (intent === 'take' && x.status === 'my_offer')
        Object.assign(x, { status: 'mine', entryId: null });
      else return refuse;
      return ok(true);
    },
  };
}

export function createFixtureEventsSource(): EventsSource {
  const events: EventView[] = [
    { ...BASE },
    { ...BASE, id: FULL_EVENT_ID, title: 'Campus fair', kind: 'fair', capacity: 1 },
    { ...BASE, id: FAIR_EVENT_ID, title: 'Spring career fair', kind: 'fair' },
  ];
  const find = (id: string) => events.find((e) => e.id === id);
  return {
    ...createSlotFixtures((id) => find(id)?.registration != null && id === FAIR_EVENT_ID),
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
