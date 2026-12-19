import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  fingerprintHashes,
  fingerprintHmac,
  StripeCustomerIdSchema,
  StripeSubscriptionIdSchema,
  type StripeSubscriptionSnapshot,
} from './port.js';
import { FakeStripe } from './testing.js';

const KEY = randomBytes(32);

describe('fingerprintHmac (design section 3)', () => {
  it('is HMAC-SHA256 under K_billing and never the card token itself', () => {
    const out = fingerprintHmac(KEY, 'card_fingerprint_one');
    expect(Buffer.from(out)).toEqual(
      createHmac('sha256', KEY).update('card_fingerprint_one').digest(),
    );
    expect(Buffer.from(out).toString('utf8')).not.toContain('card_fingerprint_one');
  });

  it('is stable per card and differs by key', () => {
    expect(fingerprintHmac(KEY, 'card1')).toEqual(fingerprintHmac(KEY, 'card1'));
    expect(fingerprintHmac(KEY, 'card1')).not.toEqual(fingerprintHmac(KEY, 'card2'));
    expect(fingerprintHmac(randomBytes(32), 'card1')).not.toEqual(fingerprintHmac(KEY, 'card1'));
  });

  it('refuses a short key and an empty or oversized fingerprint', () => {
    expect(() => fingerprintHmac(randomBytes(16), 'card1')).toThrow(/32 bytes/u);
    expect(() => fingerprintHmac(KEY, '')).toThrow();
    expect(() => fingerprintHmac(KEY, 'x'.repeat(65))).toThrow();
  });
});

describe('Stripe id schemas', () => {
  it('accept only the expected prefixes', () => {
    expect(StripeCustomerIdSchema.safeParse('cus_ABC123').success).toBe(true);
    expect(StripeCustomerIdSchema.safeParse('sub_ABC123').success).toBe(false);
    expect(StripeCustomerIdSchema.safeParse("cus_1' OR 1=1").success).toBe(false);
    expect(StripeSubscriptionIdSchema.safeParse('sub_ABC123').success).toBe(true);
    expect(StripeSubscriptionIdSchema.safeParse('sub_').success).toBe(false);
  });
});

describe('FakeStripe', () => {
  const sub: StripeSubscriptionSnapshot = {
    id: 'sub_1',
    customerId: 'cus_1',
    status: 'active',
    priceLookupKey: 'autopilot_pro_monthly',
    periodEnd: null,
    cancelAtPeriodEnd: false,
    cardFingerprint: 'card1',
  };

  it('honours idempotency keys for cancel and refund', async () => {
    const s = new FakeStripe();
    s.put(sub, { paid: true });
    await s.cancelSubscription('sub_1', 'k1');
    await s.cancelSubscription('sub_1', 'k1');
    await expect(s.refundLatestInvoice('sub_1', 'r1')).resolves.toBe('refunded');
    await expect(s.refundLatestInvoice('sub_1', 'r1')).resolves.toBe('refunded');
    await expect(s.refundLatestInvoice('sub_1', 'r2')).resolves.toBe('nothing_to_refund');
    expect(s.calls.map((c) => c.op)).toEqual(['cancel', 'refund']);
    expect(s.get('sub_1')?.status).toBe('canceled');
  });

  it('lists by customer and can simulate Stripe being down', async () => {
    const s = new FakeStripe();
    s.put(sub);
    s.put({ ...sub, id: 'sub_2', customerId: 'cus_2' });
    expect((await s.listSubscriptions('cus_1')).map((x) => x.id)).toEqual(['sub_1']);
    s.failWith = new Error('down');
    await expect(s.listSubscriptions('cus_1')).rejects.toThrow('down');
  });
});

describe('fingerprintHashes (key rotation)', () => {
  it('returns the card under every key, current (highest) version first', () => {
    const v1 = randomBytes(32);
    const v2 = randomBytes(32);
    const out = fingerprintHashes(
      [
        { version: 1, key: v1 },
        { version: 2, key: v2 },
      ],
      'card1',
    );
    expect(out.map((h) => h.keyVersion)).toEqual([2, 1]);
    expect(out[0]?.hmac).toEqual(fingerprintHmac(v2, 'card1'));
    expect(out[1]?.hmac).toEqual(fingerprintHmac(v1, 'card1'));
  });

  it('refuses no keys, too many keys and duplicate versions', () => {
    expect(() => fingerprintHashes([], 'card1')).toThrow();
    const many = Array.from({ length: 9 }, (_, i) => ({ version: i + 1, key: randomBytes(32) }));
    expect(() => fingerprintHashes(many, 'card1')).toThrow();
    expect(() =>
      fingerprintHashes(
        [
          { version: 1, key: randomBytes(32) },
          { version: 1, key: randomBytes(32) },
        ],
        'card1',
      ),
    ).toThrow(/distinct/u);
  });
});
