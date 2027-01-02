/** T-837 part 2: the events list and the event page, rendered for each state a person can be in. */
import type { EventView } from '@autopilot/contracts';
import { prerender } from 'react-dom/static';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixtureEventsSource, FAIR_EVENT_ID, SLOT_TAKEN } from '../../../events/fixture.js';
import { registerEventsSource, type EventsSource } from '../../../events/source.js';
import EventsPage from './page.js';
import EventPage from './[eventId]/page.js';
import { cancelAction, registerAction } from './actions.js';

vi.mock('./actions.js', () => ({
  registerAction: vi.fn(),
  cancelAction: vi.fn(),
  slotAction: vi.fn(),
}));
vi.mock('@autopilot/ui', async (orig) => {
  const real = await orig<Record<string, unknown>>();
  return {
    ...real,
    ActionForm: (p: { children: unknown; submitLabel: string }) => (
      <form>
        {p.children as never}
        <button>{p.submitLabel}</button>
      </form>
    ),
  };
});

const text = async (el: unknown): Promise<string> => {
  const { prelude } = await prerender(el as never);
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
};

const reg = (s: EventsSource, e: Partial<EventView> = {}): EventsSource => ({
  ...s,
  get: async (id) => {
    const r = await s.get(id);
    return r.ok ? { ok: true, value: { ...r.value, ...e } } : r;
  },
});

// The real source reads cookies, so the test that runs first needs the fixture too.
beforeEach(() => {
  registerEventsSource(createFixtureEventsSource());
});

afterEach(() => {
  registerEventsSource(createFixtureEventsSource());
});

describe('events list', () => {
  it('lists the events in the person zone, and marks the ones they registered for', async () => {
    const s = createFixtureEventsSource();
    await s.register('018f0000-0000-7000-8000-00000000e001');
    registerEventsSource(s);
    const out = await text(await EventsPage());
    expect(out).toContain('Spring info session');
    expect(out).toContain('Campus fair');
    expect(out).toContain('Registered');
    expect(out).toContain('GMT');
  });
  it('says so when there is nothing, and calmly when the API is down', async () => {
    registerEventsSource({
      ...createFixtureEventsSource(),
      list: () => Promise.resolve({ ok: true, value: [] }),
    });
    expect(await text(await EventsPage())).toContain('No events coming up');
    registerEventsSource({
      ...createFixtureEventsSource(),
      list: () => Promise.resolve({ ok: false, reason: 'unavailable' }),
    });
    expect(await text(await EventsPage())).toContain('not available right now');
  });
});

describe('event page', () => {
  const page = async (id: string) =>
    text(await EventPage({ params: Promise.resolve({ eventId: id }) }));
  const ID = '018f0000-0000-7000-8000-00000000e001';

  it('offers Register to someone who has not, and shares nothing with the host', async () => {
    const out = await page(ID);
    expect(out).toContain('Register');
    expect(out).toContain('shares nothing with the host');
    expect(out).not.toContain('Cancel my registration');
    expect(registerAction).toBeDefined();
  });
  it('offers the calendar file, the reminder words and cancel once registered', async () => {
    const s = createFixtureEventsSource();
    await s.register(ID);
    registerEventsSource(s);
    const out = await page(ID);
    expect(out).toContain('You are registered');
    expect(out).toContain('We will remind you');
    expect(out).toContain(`/events/${ID}/calendar.ics`);
    expect(out).toContain('Add to Google Calendar');
    expect(out).toContain('Cancel my registration');
    expect(cancelAction).toBeDefined();
  });
  it('shows the event zone too for an in-person event, and nothing to register for once it ended', async () => {
    registerEventsSource(
      reg(createFixtureEventsSource(), {
        place: 'in_person',
        address: '1 Main St',
        viewerTimeZone: 'Europe/London',
      }),
    );
    const inPerson = await page(ID);
    expect(inPerson).toContain('When (at the event)');
    expect(inPerson).toContain('1 Main St');
    registerEventsSource(reg(createFixtureEventsSource(), { ended: true }));
    const over = await page(ID);
    expect(over).toContain('This event has ended.');
    expect(over).not.toContain('Register</button>');
  });
  it('an event that is not there is a calm error', async () => {
    expect(await page('018f0000-0000-7000-8000-00000000ffff')).toContain(
      'That event is not available',
    );
  });
});

describe('event page slots (T-837 part 3b)', () => {
  const page = async (id: string) =>
    text(await EventPage({ params: Promise.resolve({ eventId: id }) }));
  const ID = '018f0000-0000-7000-8000-00000000e001';

  it('shows a registered person the slots of a fair, with the button each one needs', async () => {
    const s = createFixtureEventsSource();
    await s.register(FAIR_EVENT_ID);
    await s.change(FAIR_EVENT_ID, 'join', SLOT_TAKEN);
    registerEventsSource(s);
    const out = await page(FAIR_EVENT_ID);
    expect(out).toContain('Book a time');
    expect(out).toContain('Acme');
    expect(out).toContain('Book this time</button>');
    expect(out).toContain('You are waiting for this one');
    expect(out).toContain('Leave the waitlist</button>');
    expect(out).toContain('3 bookings at first');
  });
  it('offers a place that was offered, and shows no slots to someone not registered or at a talk', async () => {
    const s = createFixtureEventsSource();
    await s.register(FAIR_EVENT_ID);
    registerEventsSource({
      ...s,
      slots: async (id) => {
        const r = await s.slots(id);
        return r.ok
          ? { ok: true, value: r.value.map((x) => ({ ...x, status: 'my_offer' as const })) }
          : r;
      },
    });
    const offered = await page(FAIR_EVENT_ID);
    expect(offered).toContain('Take this place</button>');
    expect(offered).toContain('No thanks</button>');
    registerEventsSource(createFixtureEventsSource());
    expect(await page(FAIR_EVENT_ID)).not.toContain('Book a time');
    const talk = createFixtureEventsSource();
    await talk.register(ID);
    registerEventsSource(talk);
    expect(await page(ID)).not.toContain('Book a time');
    registerEventsSource({
      ...s,
      slots: () => Promise.resolve({ ok: false, reason: 'unavailable' }),
    });
    expect(await page(FAIR_EVENT_ID)).not.toContain('Book a time');
  });
});
