/** T-837 part 3b: the booking wrappers map rows and closed refusals; the SQL itself is in event-book.int.test.ts. */
import { describe, expect, it, vi } from 'vitest';
import {
  bookSlot,
  cancelBooking,
  EventBookError,
  joinWaitlist,
  leaveWaitlist,
  listEventSlots,
  takeOffer,
} from './event-book.js';
import type { Tx } from './tx.js';

const tx = (rows: unknown[] | Error): Tx =>
  ({
    execute: vi.fn(() =>
      rows instanceof Error ? Promise.reject(rows) : Promise.resolve({ rows }),
    ),
  }) as unknown as Tx;
const refusal = (text: string): Error =>
  Object.assign(new Error('Failed query'), { cause: { message: text } });
const failure = async (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => null,
    (e: unknown) => e,
  );

describe('event booking wrappers', () => {
  it('maps the slot rows the view function returns', async () => {
    const out = await listEventSlots(
      tx([
        {
          slot_id: 's1',
          starts_at: '2027-03-10T15:10:00Z',
          employer: 'Acme',
          status: 'mine',
          booking_id: 'b1',
          entry_id: null,
        },
      ]),
      'e1',
    );
    expect(out).toEqual([
      {
        slotId: 's1',
        startsAt: new Date('2027-03-10T15:10:00Z'),
        employer: 'Acme',
        status: 'mine',
        bookingId: 'b1',
        entryId: null,
      },
    ]);
  });

  it('returns the id a function gives, and reads a missing one as no offer', async () => {
    expect(await bookSlot(tx([{ id: 'b1' }]), 's1')).toBe('b1');
    expect(await joinWaitlist(tx([{ id: 'w1' }]), 's1')).toBe('w1');
    expect(await takeOffer(tx([{ id: 'b2' }]), 'w1')).toBe('b2');
    expect(await takeOffer(tx([{ id: null }]), 'w1')).toBeNull();
    const none = await failure(bookSlot(tx([]), 's1'));
    expect(none).toBeInstanceOf(EventBookError);
    expect((none as EventBookError).refusal).toBe('no_offer');
  });

  it('turns each closed refusal in the database error text into its code, and passes other errors on', async () => {
    for (const code of [
      'slot_taken',
      'not_registered',
      'person_cap',
      'employer_cap',
      'overlap',
      'not_open',
    ])
      expect(
        ((await failure(bookSlot(tx(refusal(`ERROR: ${code}`)), 's1'))) as EventBookError).refusal,
      ).toBe(code);
    const own = await failure(joinWaitlist(tx(new Error('slot_open')), 's1'));
    expect((own as EventBookError).refusal).toBe('slot_open');
    const other = await failure(bookSlot(tx(new Error('connection lost')), 's1'));
    expect(other).not.toBeInstanceOf(EventBookError);
  });

  it('reports whether a cancel or a leave changed anything', async () => {
    expect(await cancelBooking(tx([{ done: true }]), 'b1')).toBe(true);
    expect(await cancelBooking(tx([{ done: false }]), 'b1')).toBe(false);
    expect(await leaveWaitlist(tx([{ done: true }]), 'w1')).toBe(true);
    expect(await leaveWaitlist(tx([]), 'w1')).toBe(false);
  });
});
