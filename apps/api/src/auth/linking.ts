/** Account-linking decision (T-103 section 3, TM-AUT-02, S4). Pure. */
import type { SignInResult } from './types.js';

export type LinkDecision =
  | { readonly kind: 'none' }
  | { readonly kind: 'pending_confirmation' }
  | { readonly kind: 'refuse'; readonly reason: 'unverified_email' };

/**
 * A provider-reported link of an external identity to an existing account is
 * accepted only when that identity's email is provider-verified, and even then
 * the user must confirm on a signed-in screen before it takes effect.
 */
export function decideLink(result: SignInResult): LinkDecision {
  const link = result.linkedIdentity;
  if (!link) return { kind: 'none' };
  if (!link.emailVerified || !result.user.emailVerified) {
    return { kind: 'refuse', reason: 'unverified_email' };
  }
  return { kind: 'pending_confirmation' };
}
