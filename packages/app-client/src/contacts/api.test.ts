import { describe, expect, it } from 'vitest';
import { addContact, loadContacts, markContactSuppressed } from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Contacts through a Call (T-905)', () => {
  it('lists, adds with and without a role, and marks suppressed', async () => {
    const { api, call } = setup();
    expect(await loadContacts(call)).toEqual({ ok: true, value: [] });
    expect(await addContact(call, { name: 'A', email: 'a@example.com' })).toEqual({
      ok: true,
      value: 'added',
    });
    expect(await addContact(call, { name: 'A', email: 'a@example.com', roleTitle: 'CTO' })).toEqual(
      {
        ok: true,
        value: 'added',
      },
    );
    expect(await markContactSuppressed(call, ID)).toEqual({ ok: true, value: true });
    expect(api.bodies[0]).not.toContain('roleTitle');
    expect(api.bodies[1]).toContain('"roleTitle":"CTO"');
    expect(api.seen).toEqual([
      'GET /v1/contacts',
      'POST /v1/contacts',
      'POST /v1/contacts',
      'POST /v1/contacts/suppress',
    ]);
  });
});
