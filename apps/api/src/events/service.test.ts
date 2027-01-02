/**
 * T-837 events service, unit level: the closed refusals, the view, and the calendar file, with the
 * database layer mocked. The real transactions are in events.int.test.ts.
 */
import { originIt } from '@autopilot/observability/testing';
import { beforeEach, describe, expect, it as vitestIt, vi } from 'vitest';

const it = originIt(vitestIt);

const db = vi.hoisted(() => ({
  auditEventAction: vi.fn(),
  cancelEventRegistration: vi.fn(),
  getEventForCandidate: vi.fn(),
  listEventsForCandidate: vi.fn(),
  registerForEvent: vi.fn(),
  userTimeZone: vi.fn(),
  bookSlot: vi.fn(),
  cancelBooking: vi.fn(),
  joinWaitlist: vi.fn(),
  leaveWaitlist: vi.fn(),
  listEventSlots: vi.fn(),
  takeOffer: vi.fn(),
}));

vi.mock('@autopilot/db', () => {
  class EventRegisterError extends Error {
    constructor(readonly refusal: string) {
      super(refusal);
    }
  }
  class EventBookError extends Error {
    constructor(readonly refusal: string) {
      super(refusal);
    }
  }
  return { ...db, EventRegisterError, EventBookError };
});

import type { AppError } from '@autopilot/contracts';
import { createEventsService } from './service';

const { EventRegisterError, EventBookError } = (await import('@autopilot/db')) as unknown as {
  EventRegisterError: new (r: string) => Error;
  EventBookError: new (r: string) => Error;
};
const tx = {} as never;
const NOW = new Date('2027-03-01T12:00:00Z');
const svc = createEventsService(() => NOW);
const U = 'u1';
const E = 'e1';

function event(over: Record<string, unknown> = {}) {
  return {
    id: E,
    kind: 'info_session',
    place: 'online',
    access: 'open',
    title: 'Spring info session',
    text: 'Meet the team.',
    address: '1 Main St',
    timeZone: 'America/New_York',
    startsAt: new Date('2027-03-10T15:00:00Z'),
    endsAt: new Date('2027-03-10T16:00:00Z'),
    capacity: 50,
    revision: 3,
    registration: null,
    ...over,
  };
}

async function failure(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error('expected a refusal');
}

beforeEach(() => {
  vi.resetAllMocks();
  db.userTimeZone.mockResolvedValue('Europe/London');
});

describe('events service', () => {
  it('lists events with the viewer zone and whether each has ended', async () => {
    db.listEventsForCandidate.mockResolvedValue([
      event(),
      event({ id: 'e2', endsAt: new Date('2027-02-01T00:00:00Z') }),
    ]);
    const out = await svc.list(tx, U);
    expect(out.map((e) => e.ended)).toEqual([false, true]);
    expect(out[0]?.viewerTimeZone).toBe('Europe/London');
    expect(out[0]?.registration).toBeNull();
  });

  it('is not found for an event the person may not read', async () => {
    db.getEventForCandidate.mockResolvedValue(null);
    expect((await failure(svc.get(tx, U, E))).code).toBe('not_found');
    expect((await failure(svc.register(tx, U, E))).code).toBe('not_found');
    expect(db.registerForEvent).not.toHaveBeenCalled();
  });

  it('refuses a row value the contract does not know', async () => {
    db.getEventForCandidate.mockResolvedValue(event({ kind: 'rave' }));
    expect((await failure(svc.get(tx, U, E))).code).toBe('internal');
  });

  it('registers, audits by id, and returns the event with its registration', async () => {
    db.getEventForCandidate
      .mockResolvedValueOnce(event())
      .mockResolvedValueOnce(event({ registration: { id: 'r1', state: 'registered' } }));
    db.registerForEvent.mockResolvedValue('r1');
    const out = await svc.register(tx, U, E);
    expect(out.registration).toEqual({ id: 'r1', state: 'registered' });
    expect(db.auditEventAction).toHaveBeenCalledWith(
      expect.anything(),
      U,
      'event.registered',
      'r1',
      expect.any(String),
    );
  });

  it.each([
    ['needs_access', 'forbidden'],
    ['event_full', 'conflict'],
    ['event_over', 'conflict'],
    ['not_found', 'not_found'],
  ])('maps the refusal %s to %s', async (refusal, code) => {
    db.getEventForCandidate.mockResolvedValue(event());
    db.registerForEvent.mockRejectedValue(new EventRegisterError(refusal));
    const err = await failure(svc.register(tx, U, E));
    expect(err.code).toBe(code);
    expect(db.auditEventAction).not.toHaveBeenCalled();
  });

  it('passes other errors through unchanged', async () => {
    db.getEventForCandidate.mockResolvedValue(event());
    db.registerForEvent.mockRejectedValue(new Error('boom'));
    expect((await failure(svc.register(tx, U, E))).message).toBe('boom');
  });

  it('audits a cancel only when something changed', async () => {
    db.cancelEventRegistration.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await svc.cancel(tx, U, E);
    expect(db.auditEventAction).not.toHaveBeenCalled();
    await svc.cancel(tx, U, E);
    expect(db.auditEventAction).toHaveBeenCalledWith(
      expect.anything(),
      U,
      'event.cancelled',
      E,
      expect.any(String),
    );
  });

  it('gives a calendar file only to a registered person, with no place for an online event', async () => {
    db.getEventForCandidate.mockResolvedValueOnce(event());
    expect((await failure(svc.calendar(tx, E))).code).toBe('not_found');
    db.getEventForCandidate.mockResolvedValueOnce(
      event({ registration: { id: 'r1', state: 'waitlisted' } }),
    );
    expect((await failure(svc.calendar(tx, E))).code).toBe('not_found');

    db.getEventForCandidate.mockResolvedValueOnce(
      event({ registration: { id: 'r1', state: 'registered' } }),
    );
    const online = await svc.calendar(tx, E);
    expect(online.filename).toBe('event.ics');
    expect(online.ics).toContain('UID:r1@events.autopilot');
    expect(online.ics).not.toContain('1 Main St');

    db.getEventForCandidate.mockResolvedValueOnce(
      event({ place: 'in_person', registration: { id: 'r1', state: 'registered' } }),
    );
    const inPerson = await svc.calendar(tx, E);
    expect(inPerson.ics).toContain('1 Main St');
    expect(inPerson.googleUrl).toContain('calendar.google.com');
  });

  it('lists slots as the contract words them and refuses a status it does not know', async () => {
    const row = {
      slotId: 's1',
      startsAt: new Date('2027-03-10T15:10:00Z'),
      employer: 'Acme',
      status: 'open',
      bookingId: null,
      entryId: null,
    };
    db.listEventSlots.mockResolvedValueOnce([row]);
    expect(await svc.slots(tx, E)).toEqual([{ ...row, startsAt: '2027-03-10T15:10:00.000Z' }]);
    db.listEventSlots.mockResolvedValueOnce([{ ...row, status: 'odd' }]);
    expect((await failure(svc.slots(tx, E))).code).toBe('internal');
  });

  it('books a slot and audits by id, and maps each refusal to a fixed code', async () => {
    db.bookSlot.mockResolvedValueOnce('b1');
    expect(await svc.book(tx, U, 's1')).toBe('b1');
    expect(db.auditEventAction).toHaveBeenCalledWith(
      expect.anything(),
      U,
      'event.booked',
      'b1',
      expect.any(String),
    );
    db.auditEventAction.mockClear();
    for (const [refusal, code] of [
      ['no_such_slot', 'not_found'],
      ['not_registered', 'forbidden'],
      ['slot_taken', 'conflict'],
      ['person_cap', 'conflict'],
      ['employer_cap', 'conflict'],
      ['overlap', 'conflict'],
    ] as const) {
      db.bookSlot.mockRejectedValueOnce(new EventBookError(refusal));
      expect((await failure(svc.book(tx, U, 's1'))).code).toBe(code);
    }
    expect(db.auditEventAction).not.toHaveBeenCalled();
    db.bookSlot.mockRejectedValueOnce(new Error('boom'));
    expect((await failure(svc.book(tx, U, 's1'))).message).toBe('boom');
  });

  it('audits an unbook, a waitlist join or leave, and a taken offer only when something happened', async () => {
    db.cancelBooking.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await svc.unbook(tx, U, 'b1');
    await svc.unbook(tx, U, 'b1');
    db.joinWaitlist.mockResolvedValueOnce('w1');
    expect(await svc.waitlistJoin(tx, U, 's1')).toBe('w1');
    db.leaveWaitlist.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await svc.waitlistLeave(tx, U, 'w1');
    await svc.waitlistLeave(tx, U, 'w1');
    db.takeOffer.mockResolvedValueOnce(null).mockResolvedValueOnce('b2');
    expect(await svc.waitlistTake(tx, U, 'w1')).toBeNull();
    expect(await svc.waitlistTake(tx, U, 'w1')).toBe('b2');
    expect(db.auditEventAction.mock.calls.map((c: unknown[]) => c[2])).toEqual([
      'event.booking_cancelled',
      'event.waitlist_joined',
      'event.waitlist_left',
      'event.offer_taken',
    ]);
  });
});
