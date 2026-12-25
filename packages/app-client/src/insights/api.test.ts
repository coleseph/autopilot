import { describe, expect, it } from 'vitest';
import { decideInsight, loadInsights } from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Insights through a Call (T-904 part 2)', () => {
  it('loads the list and decides one insight', async () => {
    const { api, call } = setup();
    expect(await loadInsights(call)).toMatchObject({ ok: true, value: { minSample: 5 } });
    expect(await decideInsight(call, ID, 'accept')).toEqual({ ok: true, value: true });
    expect(await decideInsight(call, ID, 'dismiss')).toEqual({ ok: true, value: true });
    expect(api.seen).toEqual([
      'GET /v1/insights',
      `POST /v1/insights/${ID}/accept`,
      `POST /v1/insights/${ID}/dismiss`,
    ]);
  });
});
