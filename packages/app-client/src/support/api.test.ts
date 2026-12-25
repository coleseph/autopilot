import { describe, expect, it } from 'vitest';
import { setup, ID } from '../testing/section-setup.js';
import { createGrant, loadSupportPage, revokeGrant, startStepUp } from './index.js';

describe('Support access through a Call (T-905)', () => {
  it('loads grants and activity together, with whether there is more history', async () => {
    const { api, call } = setup();
    expect(await loadSupportPage(call)).toMatchObject({
      ok: true,
      value: { grants: [{ id: ID }], activity: [], hasMore: true },
    });
    expect([...api.seen].sort()).toEqual(['GET /v1/support/activity', 'GET /v1/support/grants']);
  });

  it('creates a grant with the ticket reference only when given, and ends one', async () => {
    const { api, call } = setup();
    const plain = await createGrant(call, { scopes: ['account'], duration: '1h' });
    expect(plain).toMatchObject({ ok: true, value: { id: ID } });
    await createGrant(call, {
      scopes: ['account', 'inbox_summary'],
      duration: '24h',
      ticketRef: 'T-9',
    });
    expect(api.bodies).toEqual([
      JSON.stringify({ scopes: ['account'], duration: '1h' }),
      JSON.stringify({ scopes: ['account', 'inbox_summary'], duration: '24h', ticketRef: 'T-9' }),
    ]);
    expect(await revokeGrant(call, ID)).toMatchObject({ ok: true });
    expect(api.seen.at(-1)).toBe(`DELETE /v1/support/grants/${ID}`);
  });

  it('starts a step-up challenge', async () => {
    const { call } = setup();
    expect(await startStepUp(call)).toEqual({ ok: true, value: { challengeId: 'c1' } });
  });
});
