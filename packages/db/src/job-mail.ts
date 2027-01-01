/**
 * What the sorter of employers' replies reads and writes (T-1014 part 3, docs/design/T-1013.md section
 * 3.3). It runs as `autopilot_mail`: the person's own rows only, and one question about whose address a
 * hash belongs to. No sender, subject or text passes through here.
 */
import { isFreeMailDomain } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import type { HeldReason } from './schema/mail-addresses.js';
import type { Tx } from './tx.js';

/** A readable copy may be opened for this long from the message's arrival (T-1013 section 5). */
export const COPY_READABLE_DAYS = 7;

export interface MailRecipient {
  readonly userId: string;
  readonly addressId: string;
  readonly way: 'application' | 'forwarding';
  readonly state: 'active' | 'paused' | 'closed';
  /** A newer application address exists. This one still accepts mail. */
  readonly replaced: boolean;
  readonly jobsHashes: readonly string[];
  readonly mailboxHash: string | null;
  /** A set-up of this address is open (T-1017). */
  readonly setupOpen: boolean;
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
    setup_open: boolean;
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
    setupOpen: r.setup_open,
  };
}

/** Which kind of address a message came to; `gmail` is mail we read in the person's mailbox. */
export type InboundSource = 'address' | 'forwarded';

/** Where the message itself is: gone, waiting to be sent on, or held until the person was told. */
export type InboundPlace =
  | { readonly state: 'sorted' }
  | {
      readonly state: 'waiting';
      readonly objectKey: string;
      /** A hiring system over the limit of one sender: it goes on, an hour later. */
      readonly later: boolean;
    }
  | {
      readonly state: 'held';
      readonly reason: Exclude<HeldReason, 'unhandled'>;
      readonly objectKey: string;
    };

/** What the forwarder needs to decide how a message goes on (T-1016 section 3). */
export interface InboundFlags {
  /** The sender passed the archive bar's sender part: authenticated, and a hiring system's domain. */
  readonly senderVerified: boolean;
  /** SES's own spam verdict FAILed. */
  readonly markedSpam: boolean;
  /** `text` when SES did not say the virus check PASSed: SES refuses such attachments, so it goes as text. */
  readonly form: 'whole' | 'text';
}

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

/** What the person's application addresses let through lately. Held mail does not count (T-1013 section 7). */
export interface MailCounts {
  /** In the last 24 hours, from anyone. */
  readonly day: number;
  /** In the last hour, from this sender. */
  readonly sender: number;
}

/**
 * Counted from the rows. With `lock`, two messages at the same moment wait for each other, so that a
 * flood cannot slip past the limit side by side.
 */
export async function mailCounts(
  tx: Tx,
  userId: string,
  senderKey: string,
  lock: boolean,
): Promise<MailCounts> {
  if (lock)
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`job-mail:${userId}`}, 0))`,
    );
  const res = await tx.execute<{ day: number; sender: number }>(sql`
    SELECT count(*)::int AS day,
           (count(*) FILTER (WHERE sender_key = decode(${senderKey}, 'hex')
                               AND created_at > now() - interval '1 hour'))::int AS sender
      FROM inbound_messages
     WHERE user_id = ${userId} AND created_at > now() - interval '24 hours'
       AND sender_key IS NOT NULL AND held_reason IS NULL`);
  return res.rows[0] ?? { day: 0, sender: 0 };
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
    /** Way 1: hex of the keyed hash that the limit of one sender counts by. */
    readonly senderKey: string | null;
    readonly category: string;
    readonly confidence: number;
    readonly method: 'rule' | 'model' | null;
    readonly receivedAt: Date;
    readonly place: InboundPlace;
    /** T-1016: what the forwarder needs to know of the message; the defaults are the cautious ones. */
    readonly flags?: InboundFlags;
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
  const later = m.place.state === 'waiting' && m.place.later;
  // The clean-up may have held the message unsorted before. What the person did with it since stays.
  await tx.execute(sql`
    INSERT INTO inbound_messages AS i (user_id, email_event_id, mail_address_id, state, held_reason,
                                       object_key, sender_key, forward_after, sender_verified, marked_spam, form)
    VALUES (${m.userId}, ${id}, ${m.addressId}, ${m.place.state},
            ${m.place.state === 'held' ? m.place.reason : null},
            ${m.place.state === 'sorted' ? null : m.place.objectKey},
            ${m.senderKey === null ? null : sql`decode(${m.senderKey}, 'hex')`},
            ${later ? sql`now() + interval '1 hour'` : null},
            ${m.flags?.senderVerified ?? false}, ${m.flags?.markedSpam ?? false}, ${m.flags?.form ?? 'whole'})
    ON CONFLICT (object_key, mail_address_id) WHERE object_key IS NOT NULL DO UPDATE
       SET email_event_id = excluded.email_event_id, sender_key = excluded.sender_key,
           sender_verified = excluded.sender_verified, marked_spam = excluded.marked_spam, form = excluded.form,
           state = CASE WHEN i.state = 'held' THEN excluded.state ELSE i.state END,
           held_reason = CASE WHEN i.state = 'held' THEN excluded.held_reason ELSE i.held_reason END,
           forward_after = CASE WHEN i.state = 'held' THEN excluded.forward_after ELSE i.forward_after END
     WHERE i.email_event_id IS NULL`);
  return id;
}

/** What the rows say of one object in the bucket. A message for two of our addresses has two. */
export interface MailObjectRow {
  readonly objectKey: string;
  readonly userId: string;
  readonly addressId: string;
  readonly state: 'sorted' | 'waiting' | 'held' | 'deleted' | 'forwarded';
  readonly toldAt: Date | null;
  readonly createdAt: Date;
}

/** Of any person. Under the scope `job_mail_lookup`. */
export async function findMailObjects(tx: Tx, keys: readonly string[]): Promise<MailObjectRow[]> {
  if (keys.length === 0) return [];
  const res = await tx.execute<{
    object_key: string;
    user_id: string;
    address_id: string;
    state: MailObjectRow['state'];
    told_at: Date | string | null;
    created_at: Date | string;
  }>(
    sql`SELECT * FROM app_mail_objects(ARRAY[${sql.join(
      keys.map((k) => sql`${k}`),
      sql`, `,
    )}]::text[])`,
  );
  return res.rows.map((r) => ({
    objectKey: r.object_key,
    userId: r.user_id,
    addressId: r.address_id,
    state: r.state,
    toldAt: r.told_at === null ? null : new Date(r.told_at),
    createdAt: new Date(r.created_at),
  }));
}

/** Holds a message that nobody sorted within a day, so that its owner hears of it. */
export async function holdUnhandled(
  tx: Tx,
  m: { readonly userId: string; readonly addressId: string; readonly objectKey: string },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO inbound_messages (user_id, mail_address_id, state, held_reason, object_key)
    VALUES (${m.userId}, ${m.addressId}, 'held', 'unhandled', ${m.objectKey})
    ON CONFLICT (object_key, mail_address_id) WHERE object_key IS NOT NULL DO NOTHING`);
}

/**
 * Gives up a held message; true when it may go. The row decides, in the moment of the update: the
 * person may have asked for the message a second ago, and then it stays.
 */
export async function endHeldMail(
  tx: Tx,
  m: { readonly userId: string; readonly addressId: string; readonly objectKey: string },
  toldBefore: Date,
): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE inbound_messages SET state = 'deleted'
     WHERE user_id = ${m.userId} AND mail_address_id = ${m.addressId} AND object_key = ${m.objectKey}
       AND state = 'held' AND told_at <= ${toldBefore.toISOString()}
    RETURNING id`);
  return res.rows.length > 0;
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

/** One row of the person's list of employers' replies (T-1015). No subject, sender address or text. */
export interface JobMailRow {
  readonly id: string;
  readonly category: string | null;
  readonly senderDomain: string | null;
  readonly receivedAt: Date;
  readonly state: 'sorted' | 'waiting' | 'held' | 'deleted' | 'forwarded';
  readonly heldReason: HeldReason | null;
  readonly way: 'application' | 'forwarding';
  readonly applicationId: string | null;
  readonly toldAt: Date | null;
  /** A copy was made and the 7 days from the message's arrival have not passed. */
  readonly readable: boolean;
}

/**
 * The newest messages that came to the person's addresses, `limit` rows from `offset`. Runs in the
 * person's own transaction: RLS limits `inbound_messages` to them, and the other two tables are
 * reached through its own foreign keys.
 */
export async function listJobMail(
  tx: Tx,
  userId: string,
  limit: number,
  offset: number,
): Promise<JobMailRow[]> {
  const res = await tx.execute<{
    id: string;
    category: string | null;
    sender_domain: string | null;
    received_at: string;
    state: JobMailRow['state'];
    held_reason: HeldReason | null;
    way: JobMailRow['way'];
    application_id: string | null;
    told_at: string | null;
    readable: boolean;
  }>(sql`
    SELECT m.id, e.category, e.sender_domain, m.state, m.held_reason, a.way,
           e.linked_application_id AS application_id, m.told_at,
           (m.copy_object IS NOT NULL
            AND coalesce(e.received_at, m.created_at) > now() - make_interval(days => ${COPY_READABLE_DAYS})) AS readable,
           coalesce(e.received_at, m.created_at) AS received_at
      FROM inbound_messages m
      JOIN mail_addresses a ON a.id = m.mail_address_id
      LEFT JOIN email_events e ON e.id = m.email_event_id
     WHERE m.user_id = ${userId}
     ORDER BY coalesce(e.received_at, m.created_at) DESC, m.id DESC
     LIMIT ${limit} OFFSET ${offset}`);
  // Raw rows give timestamps as text.
  return res.rows.map((r) => ({
    id: r.id,
    category: r.category,
    senderDomain: r.sender_domain,
    receivedAt: new Date(r.received_at),
    state: r.state,
    heldReason: r.held_reason,
    way: r.way,
    applicationId: r.application_id,
    toldAt: r.told_at === null ? null : new Date(r.told_at),
    readable: r.readable,
  }));
}

/** The id of the row that says where a message stands, from the id of its event. Null when there is none. */
export async function inboundMessageIdOf(
  tx: Tx,
  userId: string,
  eventId: string,
): Promise<string | null> {
  const res = await tx.execute<{ id: string }>(
    sql`SELECT id FROM inbound_messages WHERE user_id = ${userId} AND email_event_id = ${eventId}`,
  );
  return res.rows[0]?.id ?? null;
}

/**
 * Records that a readable copy was written (T-1015). Only a row that has none yet and is not gone:
 * returns false when nothing was recorded, and the caller then removes what it wrote.
 */
export async function setMailCopy(
  tx: Tx,
  userId: string,
  messageId: string,
  copy: { readonly object: string; readonly wrapped: Uint8Array },
): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE inbound_messages
       SET wrapped_key = ${Buffer.from(copy.wrapped)}, copy_object = ${copy.object}, copy_at = now()
     WHERE id = ${messageId} AND user_id = ${userId} AND copy_object IS NULL
       AND state IN ('waiting', 'held')`);
  return (res.rowCount ?? 0) > 0;
}

/** What the API needs to open one copy. */
export interface MailCopyRow {
  readonly wrapped: Uint8Array;
  readonly object: string;
  readonly receivedAt: Date;
  readonly readableUntil: Date;
}

/**
 * The copy of one of the person's messages, or null: none was made, it is gone, or its 7 days have passed.
 * The 7 days are checked here and not left to the bucket's rule, which works in whole days.
 */
export async function findMailCopy(
  tx: Tx,
  userId: string,
  messageId: string,
): Promise<MailCopyRow | null> {
  const res = await tx.execute<{
    wrapped_key: Uint8Array;
    copy_object: string;
    received_at: string;
    readable_until: string;
  }>(sql`
    SELECT m.wrapped_key, m.copy_object, coalesce(e.received_at, m.created_at) AS received_at,
           coalesce(e.received_at, m.created_at) + make_interval(days => ${COPY_READABLE_DAYS}) AS readable_until
      FROM inbound_messages m LEFT JOIN email_events e ON e.id = m.email_event_id
     WHERE m.id = ${messageId} AND m.user_id = ${userId}
       AND m.copy_object IS NOT NULL AND m.wrapped_key IS NOT NULL
       AND m.state IN ('waiting', 'held', 'sorted')
       AND coalesce(e.received_at, m.created_at) > now() - make_interval(days => ${COPY_READABLE_DAYS})`);
  const r = res.rows[0];
  if (r === undefined) return null;
  return {
    wrapped: new Uint8Array(r.wrapped_key),
    object: r.copy_object,
    receivedAt: new Date(r.received_at),
    readableUntil: new Date(r.readable_until),
  };
}

/** A copy whose 7 days are over. Under the scope `job_mail_lookup`; ids and the object's name only. */
export interface DueCopy {
  readonly id: string;
  readonly userId: string;
  readonly object: string;
}

export async function copiesDue(tx: Tx, before: Date, limit: number): Promise<DueCopy[]> {
  const res = await tx.execute<{ id: string; user_id: string; copy_object: string }>(
    sql`SELECT * FROM app_mail_copies_due(${before.toISOString()}::timestamptz, ${limit}::integer)`,
  );
  return res.rows.map((r) => ({ id: r.id, userId: r.user_id, object: r.copy_object }));
}

/** Forgets a copy after its object was deleted: the key goes with it, so nothing could open it again. */
export async function clearMailCopy(tx: Tx, copy: DueCopy): Promise<void> {
  await tx.execute(sql`
    UPDATE inbound_messages SET wrapped_key = NULL, copy_object = NULL, copy_at = NULL
     WHERE id = ${copy.id} AND user_id = ${copy.userId} AND copy_object = ${copy.object}`);
}

/** The message's email event, current category and linked application, for the person's own correction (T-1015). */
export async function findMailToCorrect(
  tx: Tx,
  userId: string,
  messageId: string,
): Promise<{ eventId: string; category: string | null; applicationId: string | null } | null> {
  const res = await tx.execute<{
    event_id: string;
    category: string | null;
    application_id: string | null;
  }>(sql`
    SELECT e.id AS event_id, e.category, e.linked_application_id AS application_id
      FROM inbound_messages m JOIN email_events e ON e.id = m.email_event_id
     WHERE m.id = ${messageId} AND m.user_id = ${userId} AND e.user_id = ${userId}
       AND m.state <> 'deleted'
       FOR UPDATE OF e`);
  const r = res.rows[0];
  return r === undefined
    ? null
    : { eventId: r.event_id, category: r.category, applicationId: r.application_id };
}

/** The person says the category was wrong (T-1015). Only their own event; the classifier's method is left as it was. */
export async function setEmailCategory(
  tx: Tx,
  userId: string,
  eventId: string,
  category: string,
): Promise<void> {
  await tx.execute(
    sql`UPDATE email_events SET category = ${category} WHERE id = ${eventId} AND user_id = ${userId}`,
  );
}
