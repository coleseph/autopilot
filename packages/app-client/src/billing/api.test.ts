import { describe, expect, it } from 'vitest';
import { setup } from '../testing/section-setup.js';
import {
  loadBilling,
  openAppPortal,
  openPortal,
  startAppCheckout,
  startCheckout,
} from './index.js';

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

  it('sends the phone checkout with its store and no URL, and the portal with its client', async () => {
    const { api, call } = setup();
    expect(await startAppCheckout(call, { client: 'ios' })).toMatchObject({ ok: true });
    expect(await startAppCheckout(call, { client: 'android', playToken: 'tok_1' })).toMatchObject({
      ok: true,
    });
    expect(await openAppPortal(call, 'android')).toMatchObject({ ok: true });
    expect(api.bodies.map((b) => JSON.parse(b) as unknown)).toEqual([
      { product: 'pro_monthly', client: 'ios', storefront: 'USA' },
      { product: 'pro_monthly', client: 'android', playToken: 'tok_1' },
    ]);
    expect(api.seen).toEqual([
      'POST /v1/billing/checkout',
      'POST /v1/billing/checkout',
      'POST /v1/billing/portal',
    ]);
  });
});
