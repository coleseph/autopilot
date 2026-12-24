/**
 * Shared-mailbox signal (CO-24, AB-06). Whenever an account's email or a profile's contact email is
 * set, its keyed fingerprint is stored and checked against the other accounts. A match is a signal
 * for review, never a block and never shown to the user: an audit event, a count metric and nothing
 * else. Wiring caps to it is CO-27.
 *
 * Privacy: the address is canonicalised, HMACed under K_email_fp and dropped; no log line, audit row
 * or metric carries the address or the hash. The lookup returns counts by kind, not ids.
 */
import { canonicalEmail } from '@autopilot/core';
import {
  deleteContactFingerprints,
  emailReuseElsewhere,
  flagSharedMailbox,
  upsertEmailFingerprint,
  type FingerprintKind,
  type Tx,
  type VersionedHmac,
} from '@autopilot/db';
import { writeAudit, type Logger } from '@autopilot/observability';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';
import { createHmac } from 'node:crypto';
import type { Database } from '../deps';

export interface FingerprintKey {
  readonly version: number;
  readonly key: Uint8Array;
}

/** `1`, `2-4` or `5+`: the count of other accounts, coarse on purpose. */
export function reuseBucket(others: number): '1' | '2-4' | '5+' {
  return others >= 5 ? '5+' : others >= 2 ? '2-4' : '1';
}

/** The fingerprint of an email under every retained key version, or null if it is not an address. */
export function fingerprintsOf(
  email: string,
  keys: readonly FingerprintKey[],
): VersionedHmac[] | null {
  const canon = canonicalEmail(email);
  if (canon === null) return null;
  return keys.map((k) => ({
    version: k.version,
    hmac: createHmac('sha256', k.key).update(canon).digest(),
  }));
}

export interface EmailReuse {
  /** In the caller's transaction (a profile save). A failure here never fails the save. */
  contact(tx: Tx, userId: string, profileId: string, email: string | null): Promise<void>;
  /** After a verified sign-in, in its own short transaction. Never throws. */
  account(userId: string, email: string): Promise<void>;
}

export interface EmailReuseOptions {
  readonly keys: readonly FingerprintKey[];
  readonly db: Database;
  readonly logger: Logger;
}

export function createEmailReuse(opts: EmailReuseOptions): EmailReuse {
  const { keys, db, logger } = opts;

  async function observe(
    tx: Tx,
    userId: string,
    kind: FingerprintKind,
    sourceId: string | null,
    email: string,
  ): Promise<void> {
    const hmacs = fingerprintsOf(email, keys);
    if (hmacs === null || hmacs.length === 0) return;
    const changed = await upsertEmailFingerprint(tx, { userId, kind, sourceId, hmacs });
    // Raise the signal when this account first holds the mailbox or changes it, not at every sign-in.
    if (!changed) return;
    const hits = await emailReuseElsewhere(tx, userId, hmacs);
    // The account whose change raised the signal is the one that loses abuse-sensitive weight; the
    // account that already held the mailbox is never accused (CO-27). The user is told nothing.
    if (hits.length > 0 && (await flagSharedMailbox(tx, userId)))
      await writeAudit(
        tx,
        { userId, actor: 'system:email_reuse', action: 'abuse.account_flagged', reason: 'policy' },
        logger,
      );
    for (const hit of hits) {
      const pair = `${kind}~${hit.otherKind}`;
      const bucket = reuseBucket(hit.others);
      await writeAudit(
        tx,
        {
          userId,
          actor: 'system:email_reuse',
          action: 'abuse.email_reuse',
          target: { type: 'email_reuse', id: `${pair}:${bucket}` },
          reason: 'policy',
        },
        logger,
      );
      logger.info('email reuse', { event: METRIC_EVENTS.emailReuse, pair, bucket });
    }
  }

  return {
    async contact(tx, userId, profileId, email) {
      try {
        // A savepoint, so a database error here cannot abort the profile save around it.
        await tx.transaction(async (nested) => {
          // A changed address replaces the stored fingerprint (one row per profile and version);
          // a cleared one deletes it, so a stale mailbox never keeps matching.
          if (email === null || email === '') await deleteContactFingerprints(nested, profileId);
          else await observe(nested, userId, 'contact', profileId, email);
        });
      } catch {
        logger.warn('email reuse check failed', { outcome: 'failed' });
      }
    },
    async account(userId, email) {
      try {
        await db.withUserTx(userId, (tx) => observe(tx as Tx, userId, 'account', null, email));
      } catch {
        logger.warn('email reuse check failed', { outcome: 'failed' });
      }
    },
  };
}
