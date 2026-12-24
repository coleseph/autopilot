import type { Principal } from '../deps';

/**
 * The one name for "the sign-in this request came from" (T-805, T-906): the provider session id for
 * web, `pair:<pairing id>` for a paired extension or phone, otherwise null. The request trace origin,
 * audit rows and the agent first-approval rule all use it, so a phone's actions correlate per phone.
 * The prefix keeps a pairing from ever equalling a provider session id.
 */
export function sessionRef(p: Pick<Principal, 'sid' | 'pairingId'>): string | null {
  if (p.sid !== undefined) return p.sid;
  return p.pairingId === undefined ? null : `pair:${p.pairingId}`;
}
