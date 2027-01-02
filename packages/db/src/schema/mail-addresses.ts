/**
 * Addresses for employers' replies (T-1014, docs/design/T-1013.md sections 4 and 5). Way 1 is an
 * address of ours that employers write to; way 2 is a private one that the person's own mail rule
 * sends copies to. The address itself is sealed; the gate finds a row by a keyed hash.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { ciphertext, hmac, pk, timestamps, TZ } from './columns.js';
import { companyBoards } from './discovery.js';
import { users } from './identity.js';
import { emailEvents } from './inbox.js';

/** mail_address_hashes (system, T-1014). Kept for good: an address is never given twice. No role reads it. */
export const mailAddressHashes = pgTable(
  'mail_address_hashes',
  { addressHash: hmac('address_hash').primaryKey() }, // S2 H
  (t) => [check('mail_address_hashes_hash_ck', sql`octet_length(${t.addressHash}) = 32`)],
);

/** mail_addresses (user, T-1014). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const mailAddresses = pgTable(
  'mail_addresses',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    way: text('way').$type<'application' | 'forwarding'>().notNull(), // S1
    domain: text('domain').notNull(), // S1
    encAddress: ciphertext('enc_address').notNull(), // S2 EN
    addressHash: hmac('address_hash')
      .notNull()
      .references(() => mailAddressHashes.addressHash), // S2 H
    mailboxHash: hmac('mailbox_hash'), // S2 H
    state: text('state').$type<'active' | 'paused' | 'closed'>().notNull().default('active'), // S1
    replacedAt: timestamp('replaced_at', TZ), // S1
    closedAt: timestamp('closed_at', TZ), // S1
    dropDay: date('drop_day'), // S1
    dropsOwn: integer('drops_own').notNull().default(0), // S1
    dropsOther: integer('drops_other').notNull().default(0), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('mail_addresses_hash_key').on(t.addressHash),
    uniqueIndex('mail_addresses_current_key')
      .on(t.userId, t.way)
      .where(sql`replaced_at IS NULL AND state <> 'closed'`),
    index('mail_addresses_user_idx').on(t.userId, t.createdAt),
    check('mail_addresses_way_ck', sql`${t.way} in ('application', 'forwarding')`),
    check('mail_addresses_state_ck', sql`${t.state} in ('active', 'paused', 'closed')`),
    check('mail_addresses_closed_ck', sql`(${t.state} = 'closed') = (${t.closedAt} is not null)`),
    check(
      'mail_addresses_forwarding_ck',
      sql`(${t.way} = 'forwarding') = (${t.mailboxHash} is not null) and (${t.way} = 'application' or ${t.replacedAt} is null or ${t.state} = 'closed')`,
    ),
    check(
      'mail_addresses_hash_ck',
      sql`octet_length(${t.addressHash}) = 32 and octet_length(${t.mailboxHash}) = 32`,
    ),
    check('mail_addresses_drops_ck', sql`${t.dropsOwn} >= 0 and ${t.dropsOther} >= 0`),
  ],
);

/** mail_rule_targets (user, T-1014). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const mailRuleTargets = pgTable(
  'mail_rule_targets',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    jobsHash: hmac('jobs_hash').notNull(), // S2 H
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('mail_rule_targets_user_hash_key').on(t.userId, t.jobsHash),
    check('mail_rule_targets_hash_ck', sql`octet_length(${t.jobsHash}) = 32`),
  ],
);

/** Why a message of way 1 was not sent on at once (T-1013 section 3.5). */
export type HeldReason = 'spam' | 'virus' | 'old_address' | 'too_many' | 'one_sender' | 'unhandled';

/**
 * inbound_messages (user, T-1014). Retention: 18 months. One row per message that came to an address of
 * ours, next to its email_events row, which holds what the message was. No subject, sender or text.
 */
export const inboundMessages = pgTable(
  'inbound_messages',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    /** Null for a message that was never sorted (held as `unhandled`). */
    emailEventId: uuid('email_event_id').references(() => emailEvents.id, { onDelete: 'cascade' }), // S1
    mailAddressId: uuid('mail_address_id')
      .notNull()
      .references(() => mailAddresses.id, { onDelete: 'cascade' }), // S1
    state: text('state').$type<'sorted' | 'waiting' | 'held' | 'deleted'>().notNull(), // S1
    heldReason: text('held_reason').$type<HeldReason>(), // S1
    objectKey: text('object_key'), // S1
    senderKey: hmac('sender_key'), // S2 H
    forwardAfter: timestamp('forward_after', TZ), // S1
    toldAt: timestamp('told_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('inbound_messages_event_key').on(t.emailEventId),
    index('inbound_messages_user_idx').on(t.userId, t.createdAt),
    index('inbound_messages_address_idx').on(t.mailAddressId),
    check('inbound_messages_state_ck', sql`${t.state} in ('sorted', 'waiting', 'held', 'deleted')`),
    check(
      'inbound_messages_held_ck',
      sql`(${t.state} in ('held', 'deleted')) = (${t.heldReason} is not null) and ${t.heldReason} in ('spam', 'virus', 'old_address', 'too_many', 'one_sender', 'unhandled')`,
    ),
    check(
      'inbound_messages_event_ck',
      sql`${t.emailEventId} is not null or ${t.heldReason} is not distinct from 'unhandled'`,
    ),
    check('inbound_messages_sender_ck', sql`octet_length(${t.senderKey}) = 32`),
    check('inbound_messages_told_ck', sql`${t.state} <> 'deleted' or ${t.toldAt} is not null`),
    uniqueIndex('inbound_messages_object_key')
      .on(t.objectKey, t.mailAddressId)
      .where(sql`object_key IS NOT NULL`),
    check('inbound_messages_object_ck', sql`(${t.state} = 'sorted') = (${t.objectKey} is null)`),
  ],
);

/**
 * mail_address_refusals (global, T-1014). Retention: with the board. The boards whose form took the
 * plain address after refusing ours or a tag. It names no person and holds no time.
 */
export const mailAddressRefusals = pgTable(
  'mail_address_refusals',
  {
    boardId: uuid('board_id')
      .notNull()
      .references(() => companyBoards.id, { onDelete: 'cascade' }), // S0
    way: text('way').$type<'application' | 'forwarding'>().notNull(), // S0
    domain: text('domain').notNull(), // S0: the refused mail domain; empty for a refused tag
  },
  (t) => [
    primaryKey({ name: 'mail_address_refusals_pk', columns: [t.boardId, t.way, t.domain] }),
    check('mail_address_refusals_way_ck', sql`${t.way} in ('application', 'forwarding')`),
    check(
      'mail_address_refusals_domain_ck',
      sql`(${t.way} = 'application') = (${t.domain} <> '') and length(${t.domain}) <= 253`,
    ),
  ],
);
