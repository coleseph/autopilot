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
});
