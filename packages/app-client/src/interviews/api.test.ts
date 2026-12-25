import { describe, expect, it } from 'vitest';
import {
  dismissInterview,
  editStory,
  hideStory,
  loadInterviews,
  loadPrepPack,
  regeneratePrepPack,
  scheduleInterview,
  thankYouSent,
} from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Interviews through a Call (T-905)', () => {
  it('loads the queue and changes one item', async () => {
    const { api, call } = setup();
    const list = await loadInterviews(call);
    expect(list.ok && list.value).toHaveLength(1);
    expect(await scheduleInterview(call, ID, '2026-12-30T15:00:00.000Z')).toMatchObject({
      ok: true,
    });
    expect(await thankYouSent(call, ID)).toMatchObject({ ok: true });
    expect(await dismissInterview(call, ID)).toMatchObject({ ok: true });
    expect(api.seen).toEqual([
      'GET /v1/interviews',
      `POST /v1/interviews/${ID}/schedule`,
      `POST /v1/interviews/${ID}/thank-you`,
      `POST /v1/interviews/${ID}/dismiss`,
    ]);
  });

  it('loads, rebuilds and edits the prep pack', async () => {
    const { api, call } = setup();
    expect(await loadPrepPack(call, ID)).toMatchObject({ ok: true, value: { status: 'ready' } });
    expect(await regeneratePrepPack(call, ID, 'technical')).toEqual({
      ok: true,
      value: 'building',
    });
    expect(await editStory(call, ID, { title: 'Faster pages' })).toMatchObject({ ok: true });
    expect(await hideStory(call, ID)).toEqual({ ok: true, value: true });
    expect(api.seen).toEqual([
      `GET /v1/interviews/${ID}/prep-pack`,
      `POST /v1/interviews/${ID}/prep-pack`,
      `PATCH /v1/stories/${ID}`,
      `POST /v1/stories/${ID}/hide`,
    ]);
  });
});
