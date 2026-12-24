import { contactsAdd } from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { form, redirectOf, useWebHarness } from './harness.js';

// The Next modules resolve from apps/web, so the mocks name them by that path.
const next = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(new URL('../../apps/web/package.json', import.meta.url));
  return {
    headers: req.resolve('next/headers'),
    navigation: req.resolve('next/navigation'),
    cache: req.resolve('next/cache'),
  };
});
vi.mock(next.headers, async () => (await import('./next-mocks.js')).headersModule);
vi.mock(next.navigation, async () => (await import('./next-mocks.js')).navigationModule);
vi.mock(next.cache, async () => (await import('./next-mocks.js')).cacheModule);

const actions = await import('../../apps/web/src/app/(app)/contacts/actions.js');
const api = useWebHarness();

describe('contacts actions against the API (T-811)', () => {
  it('adds a contact and says so', async () => {
    const to = await redirectOf(() =>
      actions.addContactAction(form({ name: 'Ada', email: 'ada@example.test' })),
    );
    expect(to).toBe('/contacts?notice=added');
    expect(api.current().called(contactsAdd)).toBe(true);
  });

  it('refuses a bad address before calling the API', async () => {
    const to = await redirectOf(() =>
      actions.addContactAction(form({ name: 'Ada', email: 'nope' })),
    );
    expect(to).toBe('/contacts?error=invalid');
    expect(api.current().called(contactsAdd)).toBe(false);
  });
});

describe('contacts failures (T-811)', () => {
  it.each([
    ['unauthenticated', 'signed_out'],
    ['rate_limited', 'limit_reached'],
    ['unavailable', 'unavailable'],
    ['internal', 'unavailable'],
  ] as const)('an API %s shows %s, never the API text', async (code, reason) => {
    api.current().failNext({ route: contactsAdd, code });
    const to = await redirectOf(() =>
      actions.addContactAction(form({ name: 'Ada', email: 'ada@example.test' })),
    );
    expect(to).toBe(`/contacts?error=${reason}`);
    expect(to).not.toMatch(/planted|trace/);
  });

  it('sends a signed-out visitor to sign in', async () => {
    api.current().signOut();
    const to = await redirectOf(() =>
      actions.addContactAction(form({ name: 'Ada', email: 'ada@example.test' })),
    );
    expect(to).toBe('/login');
  });

  it('marks a contact suppressed, and refuses a malformed id before the API', async () => {
    const id = '018f0000-0000-7000-8000-0000000000c1';
    expect(await redirectOf(() => actions.markSuppressedAction(form({ contactId: id })))).toBe(
      '/contacts?notice=marked',
    );
    expect(await redirectOf(() => actions.markSuppressedAction(form({ contactId: 'x' })))).toBe(
      '/contacts?error=invalid',
    );
  });
});
