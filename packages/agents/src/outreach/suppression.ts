/**
 * The global suppression list as the agents use it (T-604 sections 6, 7 and 10). Hashes are
 * HMAC-SHA256 under the platform contact key; every retained key version is checked, so a rotation
 * never un-suppresses anyone. Nothing here reads the list: it asks two definer functions.
 */
import {
  contactEmailHash,
  flagContactSuppressed,
  getOwnContactAddress,
  isSuppressed,
  suppressContact,
  type SuppressionSource,
  type Tx,
} from '@autopilot/db';

export interface ContactKey {
  readonly version: number;
  readonly key: Uint8Array;
}

function current(keys: readonly ContactKey[]): ContactKey {
  const k = [...keys].sort((a, b) => b.version - a.version)[0];
  if (k === undefined) throw new Error('no contact key configured');
  return k;
}

/** Is this address suppressed under any retained key version? Call inside the user's transaction. */
export function createContactSuppression(
  keys: readonly ContactKey[],
): (tx: Tx, email: string) => Promise<boolean> {
  if (keys.length === 0) throw new Error('no contact key configured');
  return (tx, email) =>
    isSuppressed(
      tx,
      keys.map((k) => contactEmailHash(k.key, email)),
    );
}

/**
 * A recipient's opt-out (the public page). Always succeeds the same way for any address, so the
 * response cannot be used to learn which addresses are known.
 */
export async function recordOptOut(
  tx: Tx,
  keys: readonly ContactKey[],
  email: string,
  source: Extract<SuppressionSource, 'recipient_link' | 'admin'>,
): Promise<void> {
  const k = current(keys);
  await suppressContact(tx, contactEmailHash(k.key, email), source, k.version);
}

export type UserMarkResult = 'suppressed' | 'not_found' | 'no_address';

/**
 * "They asked not to be contacted." Only a hash that matches one of the caller's own contacts can
 * be suppressed this way: the address is read from that contact under the user's RLS, never taken
 * from the request, so the endpoint cannot be used to suppress arbitrary addresses.
 */
export async function markContactSuppressed(
  tx: Tx,
  keys: readonly ContactKey[],
  contactId: string,
): Promise<UserMarkResult> {
  const row = await getOwnContactAddress(tx, contactId);
  if (!row.found) return 'not_found';
  if (row.email === null) return 'no_address';
  const k = current(keys);
  await suppressContact(tx, contactEmailHash(k.key, row.email), 'user_marked', k.version);
  await flagContactSuppressed(tx, contactId);
  return 'suppressed';
}
