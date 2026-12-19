/**
 * T-508 live suite against Stripe TEST mode (docs/design/T-508.md section 10). Runs only when
 * STRIPE_TEST_SECRET_KEY is set (a nightly CI job); the sandbox cannot reach api.stripe.com.
 *
 * Needs, in the test account (docs/runbooks/billing.md "Stripe setup"): an active recurring price
 * with lookup key `autopilot_pro_monthly`, and a Meter with event name `autopilot_applications`.
 * The SDK is used directly only to set up what the port never does (attach a test card, subscribe)
 * and to clean up; everything under test goes through the adapter.
 */
import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_HOSTED_URL, type StripePort } from './port.js';
import { createStripeAdapter } from './stripe-adapter.js';

const KEY = process.env['STRIPE_TEST_SECRET_KEY'];

describe.skipIf(KEY === undefined || KEY === '')('T-508 Stripe adapter, live test mode', () => {
  const key = KEY ?? '';
  let sdk: Stripe;
  let port: StripePort;
  const userId = randomUUID();
  let customerId = '';
  let subscriptionId = '';

  beforeAll(() => {
    // Never run this suite with a live key.
    if (!key.startsWith('sk_test_') && !key.startsWith('rk_test_'))
      throw new Error('STRIPE_TEST_SECRET_KEY must be a test-mode key');
    sdk = new Stripe(key, { telemetry: false });
    port = createStripeAdapter({ secretKey: key });
  });
  afterAll(async () => {
    if (customerId !== '') await sdk.customers.del(customerId).catch(() => undefined);
  });

  it('creates one customer per idempotency key, with only metadata.user_id', async () => {
    const key1 = `autopilot:live:${userId}`;
    customerId = await port.createCustomer(userId, key1);
    expect(await port.createCustomer(userId, key1)).toBe(customerId);
    const c = await sdk.customers.retrieve(customerId);
    expect(c.deleted).not.toBe(true);
    if (c.deleted !== true) {
      expect(c.metadata).toEqual({ user_id: userId });
      expect(c.email).toBeNull();
    }
  }, 60_000);

  it('returns Stripe-hosted Checkout and portal URLs', async () => {
    const checkout = await port.createCheckoutSession({
      customerId,
      userId,
      priceLookupKey: 'autopilot_pro_monthly',
      successUrl: 'https://app.autopilot.test/settings/billing?checkout=success',
      cancelUrl: 'https://app.autopilot.test/settings/billing?checkout=cancel',
      idempotencyKey: `autopilot:live:checkout:${userId}`,
    });
    expect(checkout).toMatch(STRIPE_HOSTED_URL);
    expect(
      await port.createPortalSession(customerId, 'https://app.autopilot.test/settings/billing'),
    ).toMatch(STRIPE_HOSTED_URL);
  }, 60_000);

  it('reads a paid subscription with its card fingerprint and lookup key', async () => {
    const pm = await sdk.paymentMethods.attach('pm_card_visa', { customer: customerId });
    await sdk.customers.update(customerId, { invoice_settings: { default_payment_method: pm.id } });
    const price = (await sdk.prices.list({ lookup_keys: ['autopilot_pro_monthly'], limit: 1 }))
      .data[0];
    expect(price).toBeDefined();
    const sub = await sdk.subscriptions.create({
      customer: customerId,
      items: [{ price: price?.id ?? '' }],
    });
    subscriptionId = sub.id;
    const [snap] = await port.listSubscriptions(customerId);
    expect(snap).toMatchObject({
      id: subscriptionId,
      customerId,
      status: 'active',
      priceLookupKey: 'autopilot_pro_monthly',
      cancelAtPeriodEnd: false,
    });
    expect(snap?.cardFingerprint).toMatch(/^[A-Za-z0-9]{8,}$/);
    expect(snap?.periodEnd).toBeInstanceOf(Date);
  }, 90_000);

  it('accepts a meter event for the customer', async () => {
    await expect(
      port.reportMeterEvent({
        eventName: 'autopilot_applications',
        customerId,
        value: 1,
        identifier: randomUUID(),
        timestamp: new Date(),
      }),
    ).resolves.toBeUndefined();
  }, 60_000);

  it('refunds and cancels idempotently', async () => {
    expect(await port.refundLatestInvoice(subscriptionId, `autopilot:live:refund:${userId}`)).toBe(
      'refunded',
    );
    const cancelKey = `autopilot:live:cancel:${userId}`;
    await port.cancelSubscription(subscriptionId, cancelKey);
    await port.cancelSubscription(subscriptionId, cancelKey);
    const [snap] = await port.listSubscriptions(customerId);
    expect(snap?.status).toBe('canceled');
  }, 90_000);
});
