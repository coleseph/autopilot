import { describe, expect, it } from 'vitest';
import { loadNeedsYou, resolveNeedsYou } from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Needs you through a Call (T-905)', () => {
  it('lists one page and resolves with exactly the fields the choice carries', async () => {
    const { api, call } = setup();
    expect(await loadNeedsYou(call)).toEqual({ ok: true, value: [] });
    expect(
      await resolveNeedsYou(call, ID, { action: 'answer', text: 'Two weeks', save: true }),
    ).toEqual({ ok: true, value: 'none' });
    expect(await resolveNeedsYou(call, ID, { action: 'answer', text: 'Once' })).toEqual({
      ok: true,
      value: 'none',
    });
    expect(await resolveNeedsYou(call, ID, { action: 'withdraw' })).toEqual({
      ok: true,
      value: 'none',
    });
    expect(api.seen).toEqual([
      'GET /v1/needs-you',
      `POST /v1/needs-you/${ID}/resolve`,
      `POST /v1/needs-you/${ID}/resolve`,
      `POST /v1/needs-you/${ID}/resolve`,
    ]);
    expect(JSON.parse(api.bodies[0] ?? '')).toEqual({
      action: 'answer',
      text: 'Two weeks',
      save: true,
    });
    expect(JSON.parse(api.bodies[1] ?? '')).toEqual({ action: 'answer', text: 'Once' });
    expect(JSON.parse(api.bodies[2] ?? '')).toEqual({ action: 'withdraw' });
  });
  it('T-956: sends "use for every employer" only with a saved answer', async () => {
    const { api, call } = setup();
    await resolveNeedsYou(call, ID, {
      action: 'answer',
      text: 'A long story',
      save: true,
      reuseEverywhere: true,
    });
    await resolveNeedsYou(call, ID, { action: 'answer', text: 'Once', reuseEverywhere: true });
    expect(JSON.parse(api.bodies[0] ?? '')).toEqual({
      action: 'answer',
      text: 'A long story',
      save: true,
      reuseEverywhere: true,
    });
    expect(JSON.parse(api.bodies[1] ?? '')).toEqual({ action: 'answer', text: 'Once' });
  });
  it('T-956: sends the picked question only with confirm_mapping', async () => {
    const { api, call } = setup();
    await resolveNeedsYou(call, ID, { action: 'confirm_mapping', intentKey: 'work_authorization' });
    await resolveNeedsYou(call, ID, { action: 'done', intentKey: 'work_authorization' });
    expect(JSON.parse(api.bodies[0] ?? '')).toEqual({
      action: 'confirm_mapping',
      intentKey: 'work_authorization',
    });
    expect(JSON.parse(api.bodies[1] ?? '')).toEqual({ action: 'done' });
  });
});
