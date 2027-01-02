import { describe, expect, it } from 'vitest';
import {
  acceptMatch,
  applyToRole,
  loadFeed,
  loadSavedRoleIds,
  loadProfiles,
  reportJob,
  skipMatch,
} from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Jobs through a Call (T-904 part 2)', () => {
  it('loads profiles and the feed, with the held count', async () => {
    const { api, call } = setup();
    expect(await loadProfiles(call)).toEqual({ ok: true, value: [] });
    expect(await loadFeed(call, ID)).toEqual({
      ok: true,
      value: { items: [], remaining: { day: 3, week: 9 }, heldCount: 1 },
    });
    expect(api.seen).toEqual(['GET /v1/profiles', `GET /v1/profiles/${ID}/queue`]);
  });

  it('accepts, skips and reports a match or posting', async () => {
    const { api, call } = setup();
    expect(await acceptMatch(call, ID)).toMatchObject({ ok: true });
    expect(await skipMatch(call, ID, 'not_interested')).toMatchObject({ ok: true });
    expect(await reportJob(call, ID, 'scam', undefined)).toMatchObject({ ok: true });
    expect(await reportJob(call, ID, 'scam', 'closed last week')).toMatchObject({ ok: true });
    expect(api.seen).toEqual([
      `POST /v1/queue/${ID}/accept`,
      `POST /v1/queue/${ID}/skip`,
      `POST /v1/jobs/${ID}/report`,
      `POST /v1/jobs/${ID}/report`,
    ]);
    expect(api.bodies.at(-1)).toContain('closed last week');
    expect(api.bodies.at(-2)).not.toContain('note');
  });

  it('T-962 reads the saved role ids, and an unreadable list is empty', async () => {
    const { api, call } = setup();
    expect([...(await loadSavedRoleIds(call))]).toEqual([ID]);
    expect(api.seen).toEqual(['GET /v1/roles/marked/saved']);
    const failing: typeof call = () =>
      Promise.resolve({ ok: false, reason: 'unavailable' } as never);
    expect((await loadSavedRoleIds(failing)).size).toBe(0);
  });

  it('T-962 applies to a role through the queue path', async () => {
    const { api, call } = setup();
    expect(await applyToRole(call, ID, ID)).toEqual({
      ok: true,
      value: { applied: true, created: true },
    });
    expect(api.seen).toEqual([`POST /v1/profiles/${ID}/roles/${ID}/apply`]);
  });
});
