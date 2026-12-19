/**
 * The Stripe port (T-508, docs/design/T-508.md sections 2 and 5). The sync worker reads Stripe only
 * through this interface, so tests swap in `FakeStripe` and no other package touches the SDK
 * (Semgrep rule autopilot.stripe-sdk-boundary).
 *
 * Every method is a network call: callers must not hold a database transaction across one.
 */
import { createHmac } from 'node:crypto';
import { z } from 'zod';

/** What the sync needs from one Stripe subscription. Nothing here comes from a webhook payload. */
export interface StripeSubscriptionSnapshot {
  readonly id: string;
  readonly customerId: string;
  readonly status: string;
  readonly priceLookupKey: string | null;
  readonly periodEnd: Date | null;
  readonly cancelAtPeriodEnd: boolean;
  /**
   * Stripe's `card.fingerprint` of the subscription's payment method (its own default, else the
   * customer's invoice default). Hash it with `fingerprintHmac` before it leaves the worker step.
   */
  readonly cardFingerprint: string | null;
}

export type RefundOutcome = 'refunded' | 'nothing_to_refund';

export interface StripePort {
  /** Every subscription of the customer, any status, read fresh from Stripe. */
  listSubscriptions(customerId: string): Promise<readonly StripeSubscriptionSnapshot[]>;
  /** Cancel now, prorated. A subscription that is already canceled counts as done. */
  cancelSubscription(subscriptionId: string, idempotencyKey: string): Promise<void>;
  /** Refund the paid amount of the subscription's latest invoice, once per idempotency key. */
  refundLatestInvoice(subscriptionId: string, idempotencyKey: string): Promise<RefundOutcome>;
}

/** Stripe ids the port accepts: a fixed prefix and a short opaque tail, never free text. */
export const StripeCustomerIdSchema = z.string().regex(/^cus_[A-Za-z0-9]{1,64}$/u);
export const StripeSubscriptionIdSchema = z.string().regex(/^sub_[A-Za-z0-9]{1,64}$/u);
/** Stripe idempotency keys are at most 255 characters. */
export const IdempotencyKeySchema = z.string().min(1).max(255);

/** Current key version for `payment_fingerprints.key_version` (bump when K_billing rotates). */
export const FINGERPRINT_KEY_VERSION = 1;

/**
 * HMAC-SHA256(K_billing, card.fingerprint): what `payment_fingerprints` stores, so a database
 * leak does not hand anyone Stripe's own card token (design section 3).
 */
export function fingerprintHmac(key: Uint8Array, cardFingerprint: string): Uint8Array {
  if (key.byteLength < 32) throw new Error('K_billing must be at least 32 bytes');
  if (cardFingerprint.length === 0 || cardFingerprint.length > 64) {
    throw new Error('card fingerprint has an unexpected length');
  }
  return createHmac('sha256', key).update(cardFingerprint, 'utf8').digest();
}
