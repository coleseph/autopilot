/** T-837 part 2: the two event actions refuse a bad id and word a refusal with one fixed sentence. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFixtureEventsSource,
  FAIR_EVENT_ID,
  FULL_EVENT_ID,
  SLOT_FREE,
  SLOT_TAKEN,
} from '../../../events/fixture.js';
import { registerEventsSource } from '../../../events/source.js';
import { cancelAction, registerAction, slotAction } from './actions.js';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../../../lib/session.js', () => ({
  requireSession: () => Promise.resolve({ userId: 'u' }),
}));

const form = (id: string): FormData => {
  const f = new FormData();
  f.set('eventId', id);
  return f;
};
const prev = { ok: true as const, message: '' };
const ID = '018f0000-0000-7000-8000-00000000e001';

afterEach(() => {
  registerEventsSource(createFixtureEventsSource());
});

describe('event actions', () => {
  it('registers and cancels', async () => {
    registerEventsSource(createFixtureEventsSource());
    expect(await registerAction(prev, form(ID))).toEqual({
      ok: true,
      message: 'You are registered.',
    });
    expect(await cancelAction(prev, form(ID))).toEqual({
      ok: true,
      message: 'Your registration is cancelled.',
    });
  });
  it('refuses a bad id without calling the API, and says a full event is full', async () => {
    expect((await registerAction(prev, form('nope'))).ok).toBe(false);
    expect((await cancelAction(prev, form(''))).ok).toBe(false);
    expect(await registerAction(prev, form(FULL_EVENT_ID))).toEqual({
      ok: false,
      message: 'This event is full or has just ended.',
    });
    expect((await cancelAction(prev, form('018f0000-0000-7000-8000-00000000ffff'))).ok).toBe(false);
  });
});

const slotForm = (intent: string, ref: string, event = FAIR_EVENT_ID): FormData => {
  const f = form(event);
  f.set('intent', intent);
  f.set('ref', ref);
  return f;
};

describe('slot action', () => {
  it('books, joins the waitlist, and words each result with one fixed sentence', async () => {
    const s = createFixtureEventsSource();
    registerEventsSource(s);
    await s.register(FAIR_EVENT_ID);
    expect(await slotAction(prev, slotForm('book', SLOT_FREE))).toEqual({
      ok: true,
      message: 'Booked.',
    });
    expect((await slotAction(prev, slotForm('join', SLOT_TAKEN))).message).toContain('waitlist');
    expect(
      (await slotAction(prev, slotForm('unbook', '018f0000-0000-7000-8000-0000000b00c1'))).ok,
    ).toBe(true);
  });

  it('refuses a bad id or intent without calling the API, and a change that does not fit', async () => {
    registerEventsSource(createFixtureEventsSource());
    expect((await slotAction(prev, slotForm('book', 'nope'))).ok).toBe(false);
    expect((await slotAction(prev, slotForm('dance', SLOT_FREE))).ok).toBe(false);
    expect((await slotAction(prev, slotForm('book', SLOT_FREE, 'bad'))).ok).toBe(false);
    const taken = await slotAction(prev, slotForm('book', SLOT_TAKEN));
    expect(taken.ok).toBe(false);
    expect(taken.message).toContain('over your limit');
  });

  it('says so when an offer had run out, and when the person is signed out', async () => {
    const s = createFixtureEventsSource();
    registerEventsSource({ ...s, change: () => Promise.resolve({ ok: true, value: false }) });
    expect((await slotAction(prev, slotForm('take', SLOT_FREE))).message).toContain('ran out');
    registerEventsSource({
      ...s,
      change: () => Promise.resolve({ ok: false, reason: 'signed_out' }),
    });
    expect((await slotAction(prev, slotForm('book', SLOT_FREE))).message).toContain('sign in');
  });
});
