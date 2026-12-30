/**
 * T-933 section 4: an unreadable purchase-link switch counts as on. The app's checkout is refused
 * (403 purchase_links_off) before anything reaches Stripe or the database.
 */
import { FakeStripe } from '@autopilot/billing/testing';
import type { DataAccess } from '@autopilot/db';
import { describe, expect, it } from 'vitest';
import { createBillingService } from './service';

describe('T-933 purchase links fail closed', () => {
  it('refuses an app checkout when the switch cannot be read, and never calls Stripe', async () => {
    const stripe = new FakeStripe();
    const data = {
      withUserTx: () => Promise.reject(new Error('database down')),
      withSystemTx: () => Promise.reject(new Error('must not run')),
    } as unknown as Pick<DataAccess, 'withUserTx' | 'withSystemTx'>;
    const svc = createBillingService({
      checkout: {
        data,
        stripe,
        webOrigin: 'https://app.autopilot.test',
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      },
    });
    for (const input of [
      { product: 'pro_monthly' as const, client: 'ios' as const, storefront: 'USA' as const },
      { product: 'pro_monthly' as const, client: 'android' as const, playToken: 'tok' },
    ]) {
      await expect(svc.checkout('u1', input)).rejects.toMatchObject({
        code: 'forbidden',
        message: 'purchase_links_off',
      });
    }
    expect(stripe.checkouts).toEqual([]);
  });

  it('an app portal without the mobile configuration is unavailable and never calls Stripe', async () => {
    const stripe = new FakeStripe();
    // The switch reads as off, so the only thing missing is the mobile portal configuration.
    const data = {
      withUserTx: (_u: string, fn: (tx: unknown) => unknown) =>
        fn({ execute: () => Promise.resolve({ rows: [{ on: false }] }) }),
    } as unknown as Pick<DataAccess, 'withUserTx' | 'withSystemTx'>;
    const svc = createBillingService({
      checkout: {
        data,
        stripe,
        webOrigin: 'https://app.autopilot.test',
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      },
    });
    await expect(svc.portal('u1', 'ios')).rejects.toMatchObject({ code: 'unavailable' });
    expect(stripe.portals).toEqual([]);
  });

  it('an app portal is refused while the switch cannot be read', async () => {
    const stripe = new FakeStripe();
    const data = {
      withUserTx: () => Promise.reject(new Error('database down')),
    } as unknown as Pick<DataAccess, 'withUserTx' | 'withSystemTx'>;
    const svc = createBillingService({
      checkout: {
        data,
        stripe,
        webOrigin: 'https://app.autopilot.test',
        portalConfigMobile: 'bpc_mobile12345',
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      },
    });
    await expect(svc.portal('u1', 'android')).rejects.toMatchObject({
      code: 'forbidden',
      message: 'purchase_links_off',
    });
    expect(stripe.portals).toEqual([]);
  });
});
