/**
 * What the sorter of employers' replies reads and writes (T-1014 part 3, docs/design/T-1013.md section
 * 3.3). It runs as `autopilot_mail`: the person's own rows only, and one question about whose address a
 * hash belongs to. No sender, subject or text passes through here.
 */
import { isFreeMailDomain } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface MailRecipient {
  readonly userId: string;
  readonly addressId: string;
  readonly way: 'application' | 'forwarding';
  readonly state: 'active' | 'paused' | 'closed';
  /** A newer application address exists. This one still accepts mail. */
  readonly replaced: boolean;
  readonly jobsHashes: readonly string[];
  readonly mailboxHash: string | null;
}

/** Whose address this is, or null. Under the scope `job_mail_lookup`. */
export async function findMailRecipient(
  tx: Tx,
  addressHash: string,
): Promise<MailRecipient | null> {
  const res = await tx.execute<{
    user_id: string;
    address_id: string;
    way: MailRecipient['way'];
    state: MailRecipient['state'];
    replaced: boolean;
    jobs_hashes: string[];
    mailbox_hash: string | null;
  }>(sql`SELECT * FROM app_mail_recipient(${addressHash})`);
  const r = res.rows[0];
  if (r === undefined) return null;
  return {
    userId: r.user_id,
    addressId: r.address_id,
    way: r.way,
    state: r.state,
    replaced: r.replaced,
    jobsHashes: r.jobs_hashes,
    mailboxHash: r.mailbox_hash,
  };
}

/** Which kind of address a message came to; `gmail` is mail we read in the person's mailbox. */
export type InboundSource = 'address' | 'forwarded';

/** Where the message itself is: gone, waiting to be sent on, or held until the person was told. */
export type InboundPlace =
  | { readonly state: 'sorted' }
  | { readonly state: 'waiting'; readonly objectKey: string }
  | {
      readonly state: 'held';
      readonly reason: 'spam' | 'virus' | 'old_address';
      readonly objectKey: string;
    };

/** The copy we have had already: null for none, else the object it still stands in, if any. */
export async function earlierCopy(
  tx: Tx,
  userId: string,
  source: InboundSource,
  messageKey: string,
): Promise<{ readonly objectKey: string | null } | null> {
  const res = await tx.execute<{ object_key: string | null }>(sql`
    SELECT i.object_key FROM email_events e LEFT JOIN inbound_messages i ON i.email_event_id = e.id
     WHERE e.user_id = ${userId} AND e.source = ${source}
       AND e.message_key = decode(${messageKey}, 'hex')`);
  const row = res.rows[0];
  return row === undefined ? null : { objectKey: row.object_key };
}

/** Records one message; returns the id of its event, or null when it was recorded before. */
export async function insertInboundMessage(
  tx: Tx,
  m: {
    readonly userId: string;
    readonly addressId: string;
    readonly source: InboundSource;
    /** Hex of the keyed hash that a second copy would have too. */
    readonly messageKey: string;
    readonly senderDomain: string | null;
    readonly category: string;
    readonly confidence: number;
    readonly method: 'rule' | 'model' | null;
    readonly receivedAt: Date;
    readonly place: InboundPlace;
  },
): Promise<string | null> {
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO email_events (user_id, source, message_key, sender_domain, category, confidence, method,
                              action_taken, dry_run, received_at)
    VALUES (${m.userId}, ${m.source}, decode(${m.messageKey}, 'hex'), ${m.senderDomain}, ${m.category},
            ${m.confidence}, ${m.method}, 'none', false, ${m.receivedAt.toISOString()})
    ON CONFLICT (user_id, source, message_key) WHERE message_key IS NOT NULL DO NOTHING
    RETURNING id`);
  const id = res.rows[0]?.id;
  if (id === undefined) return null;
  await tx.execute(sql`
    INSERT INTO inbound_messages (user_id, email_event_id, mail_address_id, state, held_reason, object_key)
    VALUES (${m.userId}, ${id}, ${m.addressId}, ${m.place.state},
            ${m.place.state === 'held' ? m.place.reason : null},
            ${m.place.state === 'sorted' ? null : m.place.objectKey})`);
  return id;
}

/**
 * True when the domain, or one above it, is held for a company this person applied to. The domain of
 * a mailbox provider never counts: anyone can write from there.
 */
export async function isEmployerDomain(tx: Tx, userId: string, domain: string): Promise<boolean> {
  const labels = domain.toLowerCase().split('.');
  const names = labels.slice(0, -1).map((_, i) => labels.slice(i).join('.'));
  if (names.length === 0 || names.some(isFreeMailDomain)) return false;
  const res = await tx.execute(sql`
    SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
     WHERE a.user_id = ${userId}
       AND lower(c.domain) IN (${sql.join(
         names.map((n) => sql`${n}`),
         sql`, `,
       )})
     LIMIT 1`);
  return res.rows.length > 0;
}
