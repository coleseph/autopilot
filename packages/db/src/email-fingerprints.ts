/**
 * Email fingerprints (CO-24, AB-06). A fingerprint is the keyed HMAC of an account's or a profile's
 * canonical email, computed by the caller; this module never sees the address. Rows are written and
 * deleted in the caller's own user transaction (RLS: own rows only). Whether another account holds
 * the same mailbox is asked only through app_email_fingerprint_elsewhere(), which returns counts per
 * kind, capped at 10, and never an id, a hash or a row.
 *
 * A fingerprint is written under every retained key version and looked up under each, so a key
 * rotation cannot turn a match into a miss. Rows of different versions are never compared.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type FingerprintKind = 'account' | 'contact';

export interface VersionedHmac {
  readonly version: number;
  readonly hmac: Uint8Array;
}

/** What the lookup found: how many OTHER accounts hold the mailbox as this kind of row (0..10). */
export interface ReuseCount {
  readonly otherKind: FingerprintKind;
  readonly others: number;
}

/**
 * Sets the user's account fingerprint, or the contact fingerprint of one profile, under each given
 * key version. Idempotent: the same mailbox again changes nothing; a changed mailbox replaces it.
 * Returns whether any row was inserted or replaced, so the caller can raise a signal once per
 * change and not on every sign-in.
 */
export async function upsertEmailFingerprint(
  tx: Tx,
  input: {
    readonly userId: string;
    readonly kind: FingerprintKind;
    /** The profile id for a contact fingerprint; null for the account email. */
    readonly sourceId: string | null;
    readonly hmacs: readonly VersionedHmac[];
  },
): Promise<boolean> {
  let changed = false;
  if ((input.kind === 'contact') !== (input.sourceId !== null))
    throw new Error('a contact fingerprint needs its profile, an account one must not have one');
  for (const { version, hmac } of input.hmacs) {
    const bytes = Buffer.from(hmac);
    if (input.kind === 'account') {
      const res = await tx.execute(sql`
        INSERT INTO email_fingerprints (user_id, kind, source_id, canon_hmac, key_version)
        VALUES (${input.userId}::uuid, 'account', NULL, ${bytes}, ${version})
        ON CONFLICT (user_id, key_version) WHERE kind = 'account'
        DO UPDATE SET canon_hmac = EXCLUDED.canon_hmac, updated_at = now()
          WHERE email_fingerprints.canon_hmac IS DISTINCT FROM EXCLUDED.canon_hmac
        RETURNING 1`);
      if ((res.rowCount ?? 0) > 0) changed = true;
    } else {
      const res = await tx.execute(sql`
        INSERT INTO email_fingerprints (user_id, kind, source_id, canon_hmac, key_version)
        VALUES (${input.userId}::uuid, 'contact', ${input.sourceId}::uuid, ${bytes}, ${version})
        ON CONFLICT (source_id, key_version) WHERE kind = 'contact'
        DO UPDATE SET canon_hmac = EXCLUDED.canon_hmac, updated_at = now()
          WHERE email_fingerprints.canon_hmac IS DISTINCT FROM EXCLUDED.canon_hmac
        RETURNING 1`);
      if ((res.rowCount ?? 0) > 0) changed = true;
    }
  }
  return changed;
}

/** Drops a profile's contact fingerprints (the override was cleared or changed). */
export async function deleteContactFingerprints(tx: Tx, profileId: string): Promise<void> {
  await tx.execute(
    sql`DELETE FROM email_fingerprints WHERE kind = 'contact' AND source_id = ${profileId}::uuid`,
  );
}

/**
 * Other accounts that hold this mailbox, by the kind of their row, the most over every key
 * version given. Empty when none. The caller must be `userId` (the function refuses otherwise).
 */
export async function emailReuseElsewhere(
  tx: Tx,
  userId: string,
  hmacs: readonly VersionedHmac[],
): Promise<ReuseCount[]> {
  const best = new Map<FingerprintKind, number>();
  for (const { version, hmac } of hmacs) {
    const res = await tx.execute<{ other_kind: string; others: number }>(
      sql`SELECT other_kind, others FROM app_email_fingerprint_elsewhere(${Buffer.from(hmac)}, ${version}, ${userId}::uuid)`,
    );
    for (const row of res.rows) {
      if (row.other_kind !== 'account' && row.other_kind !== 'contact') continue;
      best.set(row.other_kind, Math.max(best.get(row.other_kind) ?? 0, row.others));
    }
  }
  return [...best].map(([otherKind, others]) => ({ otherKind, others }));
}
