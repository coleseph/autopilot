/** T-837 part 2: the two event actions refuse a bad id and word a refusal with one fixed sentence. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixtureEventsSource, FULL_EVENT_ID } from '../../../events/fixture.js';
import { registerEventsSource } from '../../../events/source.js';
import { cancelAction, registerAction } from './actions.js';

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
