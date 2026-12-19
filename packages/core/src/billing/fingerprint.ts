/**
 * One active subscription per payment card (T-508, S1, AB-06). Pure: the caller reads
 * `activeElsewhere` under an advisory lock on the fingerprint hash.
 */
export type DuplicateDecision = 'allow' | 'block';

export function duplicateDecision(input: {
  /** HMAC of Stripe's card fingerprint, or null when the payment method has none (wallets, bank debits). */
  readonly fingerprintHmac: string | null;
  /** Another user holds an active subscription on this fingerprint. */
  readonly activeElsewhere: boolean;
}): DuplicateDecision {
  if (input.fingerprintHmac === null) return 'allow';
  return input.activeElsewhere ? 'block' : 'allow';
}
