import { describe, expect, it } from 'vitest';
import { setup } from '../testing/section-setup.js';
import { loadBilling, openPortal, startCheckout } from './index.js';

describe('Billing through a Call (T-905)', () => {
  it('loads the plan and opens checkout and the portal, sending no plan or limit', async () => {
    const { api, call } = setup();
    expect(await loadBilling(call)).toMatchObject({ ok: true, value: { plan: 'pro' } });
    expect(await startCheckout(call)).toEqual({
      ok: true,
      value: 'https://billing.example.test/session',
    });
    expect(await openPortal(call)).toEqual({
      ok: true,
      value: 'https://billing.example.test/session',
    });
    expect(api.seen).toEqual([
      'GET /v1/billing',
      'POST /v1/billing/checkout',
      'POST /v1/billing/portal',
    ]);
    expect(api.bodies).toEqual([JSON.stringify({ product: 'pro_monthly' })]);
  });
});
