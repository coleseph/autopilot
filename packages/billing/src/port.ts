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
  /**
   * Create the customer for one user, with `metadata.user_id` and nothing else: no email or name
   * (Checkout collects what Stripe needs). The idempotency key makes a retry return the same one.
   */
  createCustomer(userId: string, idempotencyKey: string): Promise<string>;
  /** A subscription Checkout Session for the price with this lookup key; returns its URL. */
  createCheckoutSession(input: CheckoutInput): Promise<string>;
  /**
   * A Customer Portal session; returns its URL. `configurationId` picks a portal configuration
   * (T-933: the app's has plan switching off); omitted, Stripe uses the account's default.
   */
  createPortalSession(
    customerId: string,
    returnUrl: string,
    configurationId?: string,
  ): Promise<string>;
  /**
   * Send one meter event. Stripe dedupes by `identifier`; the idempotency key makes a network retry
   * safe. Stripe allows one call at a time per customer and meter, so callers serialize them.
   */
  reportMeterEvent(event: MeterEventInput): Promise<void>;
  /** Every customer whose `metadata.user_id` is this user (reconcile flags more than one). */
  customersForUser(userId: string): Promise<readonly string[]>;
}

export interface MeterEventInput {
  readonly eventName: string;
  readonly customerId: string;
  readonly value: number;
  readonly identifier: string;
  readonly timestamp: Date;
}

export interface CheckoutInput {
  readonly customerId: string;
  readonly userId: string;
  readonly priceLookupKey: string;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly idempotencyKey: string;
}

/** Stripe-hosted pages only: a session URL from anywhere else is refused, never followed. */
export const STRIPE_HOSTED_URL =
  /^https:\/\/(checkout|billing)\.stripe\.com\/[A-Za-z0-9/_#%=?&.-]{1,2000}$/u;

/** Stripe ids the port accepts: a fixed prefix and a short opaque tail, never free text. */
export const StripeCustomerIdSchema = z.string().regex(/^cus_[A-Za-z0-9]{1,64}$/u);
export const StripeSubscriptionIdSchema = z.string().regex(/^sub_[A-Za-z0-9]{1,64}$/u);
/** Stripe idempotency keys are at most 255 characters. */
export const IdempotencyKeySchema = z.string().min(1).max(255);
/** A user id: the only text that goes into a Stripe search query. */
export const UserIdSchema = z.uuid();
/** Meter event identifiers are our usage_ledger ids. */
export const MeterIdentifierSchema = z.uuid();

/** One retained K_billing key. Rotation adds a higher version and keeps the old ones. */
export interface FingerprintKey {
  readonly version: number;
  readonly key: Uint8Array;
}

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

/**
 * The card under every retained key, current (highest version) first: the first is stored, and
 * every one is checked, so a rotation never lets a duplicate card through (watchdog, #169).
 */
export function fingerprintHashes(
  keys: readonly FingerprintKey[],
  cardFingerprint: string,
): { hmac: Uint8Array; keyVersion: number }[] {
  if (keys.length === 0 || keys.length > 8) throw new Error('between 1 and 8 K_billing keys');
  if (new Set(keys.map((k) => k.version)).size !== keys.length) {
    throw new Error('K_billing key versions must be distinct');
  }
  return [...keys]
    .sort((a, b) => b.version - a.version)
    .map((k) => ({ hmac: fingerprintHmac(k.key, cardFingerprint), keyVersion: k.version }));
}
