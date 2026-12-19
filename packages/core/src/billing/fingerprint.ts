/**
 * One active paid subscription per payment card (T-508 section 5.3, S1, AB-06). Pure: the worker
 * passes the other users that hold an active subscription on the same card fingerprint HMAC.
 */
export type DuplicateDecision =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'duplicate_payment_method' };

export function duplicateDecision(input: {
  readonly userId: string;
  readonly fingerprintHmac: string | null;
  readonly activeHolders: readonly string[];
}): DuplicateDecision {
  // No card on file (e.g. a 100% coupon) cannot collide; Stripe-side controls cover it.
  if (input.fingerprintHmac === null) return { ok: true };
  return input.activeHolders.some((u) => u !== input.userId)
    ? { ok: false, reason: 'duplicate_payment_method' }
    : { ok: true };
}
