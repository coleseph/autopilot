/**
 * What the forwarder reads and writes (T-1016 sections 3, 4 and 7). It runs as `autopilot_forward`,
 * as the person, in the system scope `mail_forward`: their own rows only. Nothing here reads a
 * subject, a sender address or text; the recipient is the person's own verified address.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface ForwardState {
  readonly state: string;
  readonly tries: number;
  readonly senderDomain: string;
  readonly senderVerified: boolean;
  readonly markedSpam: boolean;
  readonly textWanted: boolean;
  readonly textKey: string | null;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly paused: boolean;
}

/**
 * The row, the mailbox and whether it is paused. A mailbox that differs from the one on record (by its
 * keyed hash) starts fresh: no refusals, no pause.
 */
export async function loadForward(
  tx: Tx,
  userId: string,
  messageId: string,
  hashOf: (email: string) => Buffer,
): Promise<ForwardState | null> {
  const who = await tx.execute<{ email: string }>(
    sql`SELECT email FROM users WHERE id = ${userId}`,
  );
  const email = who.rows[0]?.email;
  if (email === undefined) return null;
  const hex = hashOf(email).toString('hex');
  await tx.execute(sql`
    INSERT INTO mail_destinations (user_id, mailbox_hash) VALUES (${userId}, decode(${hex}, 'hex'))
    ON CONFLICT (user_id) DO UPDATE
       SET mailbox_hash = excluded.mailbox_hash, refusals = 0, paused_at = NULL, pause_reason = NULL
     WHERE mail_destinations.mailbox_hash <> excluded.mailbox_hash`);
  const res = await tx.execute<{
    state: string;
    tries: number;
    sender_domain: string | null;
    sender_verified: boolean;
    marked_spam: boolean;
    text_wanted: boolean;
    text_key: string | null;
    email: string;
    verified: boolean;
    paused: boolean;
  }>(sql`
    SELECT i.state, f.tries, e.sender_domain, i.sender_verified, i.marked_spam,
           (f.text_wanted_at IS NOT NULL) AS text_wanted, f.text_key, u.email,
           (u.email_verified_at IS NOT NULL) AS verified, (d.paused_at IS NOT NULL) AS paused
      FROM inbound_messages i
      JOIN mail_forwards f ON f.message_id = i.id
      JOIN email_events e ON e.id = i.email_event_id
      JOIN users u ON u.id = i.user_id
      JOIN mail_destinations d ON d.user_id = i.user_id
     WHERE i.id = ${messageId} AND i.user_id = ${userId}`);
  const r = res.rows[0];
  if (r === undefined) return null;
  return {
    state: r.state,
    tries: r.tries,
    senderDomain: r.sender_domain ?? '',
    senderVerified: r.sender_verified,
    markedSpam: r.marked_spam,
    textWanted: r.text_wanted,
    textKey: r.text_key,
    email: r.email,
    emailVerified: r.verified,
    paused: r.paused,
  };
}

/** SES took the message. The lease stays until it ends, so that no one sends it again meanwhile. */
export async function markAccepted(tx: Tx, messageId: string, at: Date): Promise<void> {
  await tx.execute(sql`
    UPDATE mail_forwards SET accepted_at = ${at.toISOString()}, next_try_at = NULL
     WHERE message_id = ${messageId} AND delivered_at IS NULL`);
}

/** Gives the lease back; the row is due again at `at`. */
export async function deferForward(tx: Tx, messageId: string, at: Date): Promise<void> {
  await tx.execute(sql`
    UPDATE mail_forwards SET lease_until = NULL, next_try_at = ${at.toISOString()}
     WHERE message_id = ${messageId} AND delivered_at IS NULL`);
}

/** A text version is asked for: the sorter makes it, and the row is due again when it is there. */
export async function askForText(tx: Tx, messageId: string, at: Date): Promise<void> {
  await tx.execute(sql`
    UPDATE mail_forwards SET text_wanted_at = coalesce(text_wanted_at, ${at.toISOString()}),
           lease_until = NULL, next_try_at = ${new Date(at.getTime() + 60_000).toISOString()}
     WHERE message_id = ${messageId} AND delivered_at IS NULL`);
}

/**
 * A failed try. The next one comes after `retryMinutes`; after the second, or 2 hours after the
 * message came, the message is held as `refused` (the person hears of it, and we go on trying).
 */
export async function failForwardTry(
  tx: Tx,
  messageId: string,
  at: Date,
  result: 'bounced' | 'soft_bounced' | 'refused_address',
  retryMinutes: number,
): Promise<{ held: boolean }> {
  const next = new Date(at.getTime() + retryMinutes * 60_000).toISOString();
  const res = await tx.execute<{ tries: number }>(sql`
    UPDATE mail_forwards SET accepted_at = NULL, lease_until = NULL, next_try_at = ${next},
           last_result = ${result}
     WHERE message_id = ${messageId} AND delivered_at IS NULL RETURNING tries`);
  const tries = res.rows[0]?.tries ?? 0;
  const held = await tx.execute(sql`
    UPDATE inbound_messages SET state = 'held', held_reason = 'refused'
     WHERE id = ${messageId} AND state = 'waiting'
       AND (${tries} >= 2 OR created_at <= ${new Date(at.getTime() - 2 * 3_600_000).toISOString()})
    RETURNING id`);
  return { held: held.rows.length > 0 };
}

/**
 * SES delivered it. The message is `forwarded` (from `held` as well), the lease and the next try are
 * gone, and refusals start at 0 again. The object is deleted by the caller, which then calls
 * `clearForwardedObject`.
 */
export async function markDelivered(
  tx: Tx,
  userId: string,
  messageId: string,
  at: Date,
): Promise<{ objectKey: string | null; textKey: string | null }> {
  const text = await tx.execute<{ text_key: string | null }>(sql`
    UPDATE mail_forwards f SET delivered_at = coalesce(f.delivered_at, ${at.toISOString()}),
           lease_until = NULL, next_try_at = NULL, last_result = NULL, text_key = NULL
      FROM (SELECT message_id, text_key FROM mail_forwards WHERE message_id = ${messageId}) old
     WHERE f.message_id = old.message_id RETURNING old.text_key`);
  const moved = await tx.execute<{ object_key: string | null }>(sql`
    UPDATE inbound_messages SET state = 'forwarded', held_reason = NULL
     WHERE id = ${messageId} AND state IN ('waiting', 'held') RETURNING object_key`);
  await tx.execute(sql`
    UPDATE mail_destinations SET refusals = 0, paused_at = NULL, pause_reason = NULL
     WHERE user_id = ${userId}`);
  return { objectKey: moved.rows[0]?.object_key ?? null, textKey: text.rows[0]?.text_key ?? null };
}

/** The object is gone: the key is cleared. Only a `forwarded` row may lose it. */
export async function clearForwardedObject(tx: Tx, messageId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE inbound_messages SET object_key = NULL WHERE id = ${messageId} AND state = 'forwarded'`);
}

/**
 * A permanent bounce counts one refusal; the second in a row pauses the mailbox, and everything is
 * held as `refused`. A complaint pauses at once. Returns whether the mailbox is paused now.
 */
export async function countRefusal(
  tx: Tx,
  userId: string,
  reason: 'refused' | 'complaint',
): Promise<boolean> {
  const res = await tx.execute<{ paused: boolean }>(sql`
    UPDATE mail_destinations
       SET refusals = refusals + ${reason === 'refused' ? 1 : 0},
           paused_at = CASE WHEN ${reason} = 'complaint' OR refusals + 1 >= 2
                            THEN coalesce(paused_at, now()) ELSE paused_at END,
           pause_reason = CASE WHEN ${reason} = 'complaint' OR refusals + 1 >= 2
                               THEN coalesce(pause_reason, ${reason}) ELSE pause_reason END
     WHERE user_id = ${userId} RETURNING (paused_at IS NOT NULL) AS paused`);
  const paused = res.rows[0]?.paused === true;
  if (paused)
    await tx.execute(sql`
      UPDATE inbound_messages SET state = 'held', held_reason = 'refused'
       WHERE user_id = ${userId} AND state = 'waiting'`);
  return paused;
}

/** "Start forwarding again" (section 7): the person ends the pause. */
export async function resumeForwarding(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE mail_destinations SET refusals = 0, paused_at = NULL, pause_reason = NULL
     WHERE user_id = ${userId}`);
}

export interface ForwardRowState {
  readonly tries: number;
  readonly acceptedAt: Date | null;
  readonly deliveredAt: Date | null;
  readonly delayedAt: Date | null;
  readonly nextTryAt: Date | null;
  readonly wantsText: boolean;
}

const dateOf = (v: string | Date | null): Date | null => (v === null ? null : new Date(v));

/** The row SES's event is about, as the person. Null when it is gone. */
export async function readForwardRow(tx: Tx, messageId: string): Promise<ForwardRowState | null> {
  const res = await tx.execute<{
    tries: number;
    accepted_at: string | null;
    delivered_at: string | null;
    delayed_at: string | null;
    next_try_at: string | null;
    wants_text: boolean;
  }>(sql`
    SELECT tries, accepted_at, delivered_at, delayed_at, next_try_at,
           (text_wanted_at IS NOT NULL) AS wants_text
      FROM mail_forwards WHERE message_id = ${messageId}`);
  const r = res.rows[0];
  if (r === undefined) return null;
  return {
    tries: r.tries,
    acceptedAt: dateOf(r.accepted_at),
    deliveredAt: dateOf(r.delivered_at),
    delayedAt: dateOf(r.delayed_at),
    nextTryAt: dateOf(r.next_try_at),
    wantsText: r.wants_text,
  };
}

/** Writes what an event changed in the row (never `tries`: only a claim raises it). */
export async function saveForwardRow(
  tx: Tx,
  messageId: string,
  row: ForwardRowState,
  lastResult: string | null,
): Promise<void> {
  const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());
  await tx.execute(sql`
    UPDATE mail_forwards
       SET accepted_at = ${iso(row.acceptedAt)}, delayed_at = ${iso(row.delayedAt)},
           next_try_at = ${iso(row.nextTryAt)},
           text_wanted_at = CASE WHEN ${row.wantsText} THEN coalesce(text_wanted_at, now()) ELSE text_wanted_at END,
           last_result = coalesce(${lastResult}, last_result)
     WHERE message_id = ${messageId}`);
}

/** SES found a virus on the way out: the message is held as `virus` and waits for the person. */
export async function holdForVirus(tx: Tx, messageId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE inbound_messages SET state = 'held', held_reason = 'virus'
     WHERE id = ${messageId} AND state IN ('waiting', 'held')`);
}

/**
 * "Send it to me" (section 6): held messages of this person go out. Runs as the person through
 * `app_mail_release`, which also stops at 200 a day. Returns how many were released; a message that
 * is not held, or not theirs, is left alone and not counted.
 */
export async function releaseMail(tx: Tx, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const list = sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  );
  const res = await tx.execute<{ n: number }>(
    sql`SELECT app_mail_release(ARRAY[${list}]::uuid[]) AS n`,
  );
  return res.rows[0]?.n ?? 0;
}

/** "Rejections: send each one, or one summary a week" (section 6). */
export async function setRejectionMail(
  tx: Tx,
  userId: string,
  mode: 'forward' | 'summary',
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO user_settings (user_id, rejection_mail) VALUES (${userId}, ${mode})
    ON CONFLICT (user_id) DO UPDATE SET rejection_mail = excluded.rejection_mail`);
}

export async function readRejectionMail(tx: Tx, userId: string): Promise<'forward' | 'summary'> {
  const res = await tx.execute<{ m: 'forward' | 'summary' }>(
    sql`SELECT rejection_mail AS m FROM user_settings WHERE user_id = ${userId}`,
  );
  return res.rows[0]?.m ?? 'forward';
}

/** What the settings page shows: how rejections reach the person, and whether forwarding is paused. */
export async function readForwardingState(
  tx: Tx,
  userId: string,
): Promise<{ rejectionMail: 'forward' | 'summary'; pausedFor: 'refused' | 'complaint' | null }> {
  const res = await tx.execute<{
    m: 'forward' | 'summary' | null;
    p: 'refused' | 'complaint' | null;
  }>(sql`
    SELECT (SELECT rejection_mail FROM user_settings WHERE user_id = ${userId}) AS m,
           (SELECT pause_reason FROM mail_destinations WHERE user_id = ${userId}) AS p`);
  return { rejectionMail: res.rows[0]?.m ?? 'forward', pausedFor: res.rows[0]?.p ?? null };
}

/** A message the forwarder asked a text version of (section 5). No address of the person. */
export interface TextDue {
  readonly messageId: string;
  readonly userId: string;
  readonly objectKey: string;
  readonly senderDomain: string;
  readonly senderVerified: boolean;
  readonly markedSpam: boolean;
  readonly form: 'whole' | 'text';
  readonly releasedFrom: string | null;
  readonly lastResult: string | null;
  readonly receivedAt: Date;
}

/** Of any person, under the scope `job_mail_lookup`: the sorter makes these. */
export async function textsDue(tx: Tx, limit: number): Promise<TextDue[]> {
  const res = await tx.execute<{
    message_id: string;
    user_id: string;
    object_key: string;
    sender_domain: string | null;
    sender_verified: boolean;
    marked_spam: boolean;
    form: 'whole' | 'text';
    released_from: string | null;
    last_result: string | null;
    received_at: string | Date;
  }>(sql`SELECT * FROM app_mail_text_due(${limit}::integer)`);
  return res.rows.map((r) => ({
    messageId: r.message_id,
    userId: r.user_id,
    objectKey: r.object_key,
    senderDomain: r.sender_domain ?? '',
    senderVerified: r.sender_verified,
    markedSpam: r.marked_spam,
    form: r.form,
    releasedFrom: r.released_from,
    lastResult: r.last_result,
    receivedAt: new Date(r.received_at),
  }));
}

/** Where the text version lies. Set once; the forwarder deletes the object when the message is delivered. */
export async function setTextKey(
  tx: Tx,
  userId: string,
  messageId: string,
  key: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE mail_forwards SET text_key = ${key}
     WHERE message_id = ${messageId} AND user_id = ${userId} AND text_key IS NULL`);
}

/** True when this message was really sent on to this person in the last 30 days (a mark counts only then). */
export async function forwardSeen(tx: Tx, messageId: string, userId: string): Promise<boolean> {
  const res = await tx.execute<{ seen: boolean }>(
    sql`SELECT app_mail_forward_seen(${messageId}::uuid, ${userId}::uuid, 30) AS seen`,
  );
  return res.rows[0]?.seen === true;
}

/** Held because SES said nothing for 26 hours. Only a message still waiting and not delivered. */
export async function holdSilent(tx: Tx, messageId: string): Promise<boolean> {
  const res = await tx.execute<{ id: string }>(sql`
    UPDATE inbound_messages SET state = 'held', held_reason = 'unhandled'
     WHERE id = ${messageId} AND state = 'waiting'
       AND NOT EXISTS (SELECT 1 FROM mail_forwards f WHERE f.message_id = ${messageId} AND f.delivered_at IS NOT NULL)
    RETURNING id`);
  return res.rows.length > 0;
}

/** Messages SES accepted more than 26 hours ago and never reported on (ids only). */
export async function silentForwards(
  tx: Tx,
  limit: number,
): Promise<{ userId: string; messageId: string }[]> {
  const res = await tx.execute<{ user_id: string; message_id: string }>(
    sql`SELECT * FROM app_mail_forward_silent(${limit})`,
  );
  return res.rows.map((r) => ({ userId: r.user_id, messageId: r.message_id }));
}

export interface HeldRow {
  readonly id: string;
  readonly domain: string | null;
  readonly verified: boolean;
  readonly reason: string;
  readonly createdAt: Date;
}

/** People who have held mail nobody told them of (ids only). */
export async function peopleToTell(
  tx: Tx,
  limit: number,
): Promise<{ userId: string; moreThanRejections: boolean }[]> {
  const res = await tx.execute<{ user_id: string; more_than_rejections: boolean }>(
    sql`SELECT * FROM app_mail_held_untold(${limit})`,
  );
  return res.rows.map((r) => ({
    userId: r.user_id,
    moreThanRejections: r.more_than_rejections,
  }));
}

/** The held mail of this person that they were not told of, oldest first (as the person). */
export async function heldUntold(tx: Tx): Promise<HeldRow[]> {
  const res = await tx.execute<{
    id: string;
    sender_domain: string | null;
    sender_verified: boolean;
    held_reason: string;
    created_at: string;
  }>(sql`
    SELECT i.id, e.sender_domain, i.sender_verified, i.held_reason, i.created_at
      FROM inbound_messages i LEFT JOIN email_events e ON e.id = i.email_event_id
     WHERE i.state = 'held' AND i.told_at IS NULL
     ORDER BY i.created_at LIMIT 200`);
  return res.rows.map((r) => ({
    id: r.id,
    domain: r.sender_domain,
    verified: r.sender_verified,
    reason: r.held_reason,
    createdAt: new Date(r.created_at),
  }));
}

/** SES took the notice (or the app shows it, when no mail can go): these messages are told of. */
export async function markTold(tx: Tx, ids: readonly string[], by: 'email' | 'app'): Promise<void> {
  if (ids.length === 0) return;
  const list = sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );
  await tx.execute(
    sql`UPDATE inbound_messages SET told_at = now(), told_by = ${by} WHERE id IN (${list}) AND state = 'held' AND told_at IS NULL`,
  );
}

/** Seconds the oldest message that is due has waited to be forwarded; 0 when nothing is due. */
export async function oldestDueSeconds(tx: Tx): Promise<number> {
  const res = await tx.execute<{ age: number }>(sql`SELECT app_mail_forward_oldest() AS age`);
  return res.rows[0]?.age ?? 0;
}

/** T-1016 section 8: the next ask for one bounce to a closed address that is due, or null. Our address and SES's id only. */
export async function nextBounce(
  tx: Tx,
): Promise<{ id: string; sesId: string; to: string } | null> {
  const res = await tx.execute<{ id: string; ses_id: string; to_address: string }>(
    sql`SELECT * FROM app_mail_bounce_next()`,
  );
  const r = res.rows[0];
  return r === undefined ? null : { id: r.id, sesId: r.ses_id, to: r.to_address };
}

/** The bounce was sent, or SES will never take it (too old, unknown message). */
export async function bounceDone(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`SELECT app_mail_bounce_done(${id})`);
}
