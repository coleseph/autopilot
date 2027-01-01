import { describe, expect, it } from 'vitest';
import {
  cancelEventRegistration,
  changeSlot,
  loadEventSlots,
  SLOT_ACTION,
  SLOT_STATUS_TEXT,
  slotWhen,
  EVENT_KIND_LABEL,
  eventWhen,
  loadEvent,
  loadEventCalendar,
  loadEvents,
  registerForEvent,
  reminderSentence,
} from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Events through a Call (T-837)', () => {
  it('lists, opens, registers, cancels and reads the calendar file', async () => {
    const { api, call } = setup();
    const list = await loadEvents(call);
    expect(list).toMatchObject({ ok: true });
    expect(await loadEvent(call, ID)).toMatchObject({ ok: true });
    expect(await registerForEvent(call, ID)).toMatchObject({ ok: true });
    expect(await cancelEventRegistration(call, ID)).toEqual({ ok: true, value: true });
    expect(await loadEventCalendar(call, ID)).toMatchObject({ ok: true });
    expect(api.seen).toEqual([
      'GET /v1/events',
      `GET /v1/events/${ID}`,
      `POST /v1/events/${ID}/registration`,
      `DELETE /v1/events/${ID}/registration`,
      `GET /v1/events/${ID}/calendar`,
    ]);
  });
});

describe('Booking and the waitlist through a Call (T-837 part 3b)', () => {
  it('lists the slots and runs the five changes on the right routes', async () => {
    const { api, call } = setup();
    expect(await loadEventSlots(call, ID)).toMatchObject({ ok: true });
    for (const intent of ['book', 'unbook', 'join', 'leave', 'take'] as const)
      expect(await changeSlot(call, ID, intent, ID)).toEqual({ ok: true, value: true });
    expect(api.seen).toEqual([
      `GET /v1/events/${ID}/slots`,
      `POST /v1/events/${ID}/slots/${ID}/booking`,
      `DELETE /v1/events/${ID}/bookings/${ID}`,
      `POST /v1/events/${ID}/slots/${ID}/waitlist`,
      `DELETE /v1/events/${ID}/waitlist/${ID}`,
      `POST /v1/events/${ID}/waitlist/${ID}/take`,
    ]);
  });

  it('gives one button per status, in the person zone, with words for every status', () => {
    for (const status of ['open', 'mine', 'my_offer', 'waiting', 'full'] as const) {
      expect(SLOT_STATUS_TEXT[status]).not.toBe('');
      expect(SLOT_ACTION[status].length).toBeGreaterThan(0);
    }
    expect(SLOT_ACTION.my_offer.map((a) => a.intent)).toEqual(['take', 'leave']);
    const e = {
      id: ID,
      kind: 'fair' as const,
      place: 'online' as const,
      access: 'open' as const,
      title: 'Fair',
      text: '',
      address: null,
      timeZone: 'America/Los_Angeles',
      viewerTimeZone: 'America/New_York',
      startsAt: '2027-03-15T17:00:00.000Z',
      endsAt: '2027-03-15T19:00:00.000Z',
      capacity: 10,
      ended: false,
      registration: null,
    };
    const slot = {
      slotId: ID,
      startsAt: '2027-03-15T17:10:00.000Z',
      employer: 'Acme',
      status: 'open' as const,
      bookingId: null,
      entryId: null,
    };
    expect(slotWhen(slot, e)).toContain('1:10 PM');
  });
});

describe('words and times for the event screens', () => {
  const base = {
    id: ID,
    kind: 'fair' as const,
    place: 'in_person' as const,
    access: 'open' as const,
    title: 'Fair',
    text: '',
    address: '1 Main St',
    timeZone: 'America/Los_Angeles',
    viewerTimeZone: 'America/New_York',
    startsAt: '2027-03-15T17:00:00.000Z',
    endsAt: '2027-03-15T19:00:00.000Z',
    capacity: 10,
    ended: false,
    registration: null,
  };
  it('shows the start in the person zone and the event zone for an in-person event', () => {
    const w = eventWhen(base);
    expect(w.local).toContain('1:00 PM');
    expect(w.eventZone).toContain('10:00 AM');
    expect(eventWhen({ ...base, place: 'online' }).eventZone).toBeNull();
    expect(eventWhen({ ...base, viewerTimeZone: null }).local).toContain('UTC');
  });
  it('names the reminders still ahead and says so when none are', () => {
    expect(reminderSentence(base, new Date('2027-03-01T00:00:00Z'))).toContain('a week before');
    expect(reminderSentence(base, new Date('2027-03-15T16:30:00Z'))).not.toContain('a week');
    expect(reminderSentence(base, new Date('2027-03-15T17:30:00Z'))).toContain('no reminders');
    expect(EVENT_KIND_LABEL.fair).toBe('Job fair');
  });
});
