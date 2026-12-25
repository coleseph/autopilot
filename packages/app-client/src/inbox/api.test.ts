import { describe, expect, it } from 'vitest';
import { disconnectGmail, loadInbox, setMode, undoActivity } from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Inbox through a Call (T-905)', () => {
  it('loads status, and the recent activity when Gmail is connected', async () => {
    const { api, call } = setup();
    expect(await loadInbox(call)).toMatchObject({
      ok: true,
      value: { status: { connected: true, status: 'active' }, activity: [{ id: ID }] },
    });
    expect(api.seen.sort()).toEqual(['GET /v1/inbox/gmail', 'GET /v1/inbox/gmail/activity']);
  });

  it('sets the mode, undoes one action and disconnects', async () => {
    const { api, call } = setup();
    expect(await setMode(call, 'active')).toMatchObject({ ok: true, value: { mode: 'active' } });
    expect(await undoActivity(call, ID)).toEqual({ ok: true, value: 'reverted' });
    expect(await disconnectGmail(call)).toEqual({ ok: true, value: true });
    expect(api.seen).toEqual([
      'PUT /v1/inbox/gmail/mode',
      `POST /v1/inbox/gmail/activity/${ID}/undo`,
      'DELETE /v1/inbox/gmail',
    ]);
    expect(api.bodies).toContain(JSON.stringify({ mode: 'active' }));
  });
});
