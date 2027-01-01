/** Domain: inbox (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, ciphertext, hmac, pk, timestamps } from './columns.js';
import { applications } from './applying.js';
import { users } from './identity.js';

/** gmail_connections (user, T-504). Retention: purged on disconnect. */
export const gmailConnections = pgTable(
  'gmail_connections',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    googleSub: text('google_sub'), // S2 N
    email: text('email').notNull(), // S2 N
    encRefreshToken: ciphertext('enc_refresh_token'), // S2 KN
    encAccessToken: ciphertext('enc_access_token'), // S2 KN
    scopes: text('scopes').array(), // S1
    historyId: uuid('history_id'), // S1 (unused: Gmail history ids are 64-bit integers; see history_cursor)
    historyCursor: text('history_cursor'), // S1
    lastSyncAt: timestamp('last_sync_at', TZ), // S1
    lastPushAt: timestamp('last_push_at', TZ), // S1
    watchExpiresAt: timestamp('watch_expires_at', TZ), // S1
    mode: text('mode'), // S1
    status: text('status').notNull(), // S1
    revokedAt: timestamp('revoked_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('gmail_connections_user_idx').on(t.userId),
    uniqueIndex('gmail_connections_user_key').on(t.userId),
    uniqueIndex('gmail_connections_mailbox_key').on(sql`lower(${t.email})`),
    check('gmail_connections_mode_ck', sql`${t.mode} in ('dry_run', 'active')`),
    check('gmail_connections_cursor_ck', sql`${t.historyCursor} ~ '^[0-9]{1,20}$'`),
  ],
);

/**
 * gmail_connect_ledger (global, T-1018). One row per Gmail connection ever made, kept after a disconnect or
 * an account deletion: Google's limit of 100 users is for the life of the project. Holds an id and a date.
 * No policy and no grant to the app roles; only app_gmail_ledger_admit reads or writes it.
 */
export const gmailConnectLedger = pgTable('gmail_connect_ledger', {
  connectionId: uuid('connection_id').primaryKey(), // S0
  connectedAt: timestamp('connected_at', TZ).defaultNow().notNull(), // S0
});

/** email_rules (user, T-501). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const emailRules = pgTable(
  'email_rules',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    kind: text('kind').notNull(), // S1
    query: text('query'), // S2
    label: text('label').notNull(), // S1
    action: text('action').notNull(), // S1
    version: integer('version'), // S1
    ...timestamps(),
  },
  (t) => [index('email_rules_user_idx').on(t.userId)],
);

/** email_events (user, T-504). Retention: 18 months. No bodies or subjects stored (D-16). Verification-code mail is categorised and never actioned. */
export const emailEvents = pgTable(
  'email_events',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    gmailMessageId: text('gmail_message_id'), // S2
    gmailThreadId: text('gmail_thread_id'), // S2
    senderDomain: text('sender_domain'), // S1
    senderAddress: text('sender_address'), // S2 N
    subjectHash: hmac('subject_hash'), // S2 H
    category: text('category'), // S1
    confidence: doublePrecision('confidence'), // S1
    method: text('method'), // S1
    actionTaken: text('action_taken'), // S1
    linkedApplicationId: uuid('linked_application_id').references(() => applications.id), // S1
    receivedAt: timestamp('received_at', TZ), // S1
    dryRun: boolean('dry_run').default(true).notNull(), // S1
    /** T-1014: read from their mailbox, or sent to an address of ours by the employer or by their rule. */
    source: text('source').$type<'gmail' | 'address' | 'forwarded'>().notNull().default('gmail'), // S1
    messageKey: hmac('message_key'), // S2 H
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('email_events_user_message_key').on(t.userId, t.gmailMessageId),
    uniqueIndex('email_events_source_key')
      .on(t.userId, t.source, t.messageKey)
      .where(sql`message_key IS NOT NULL`),
    index('email_events_application_idx').on(t.linkedApplicationId),
    check('email_events_source_ck', sql`${t.source} in ('gmail', 'address', 'forwarded')`),
    check(
      'email_events_message_key_ck',
      sql`(${t.source} = 'gmail') = (${t.messageKey} is null) and octet_length(${t.messageKey}) = 32`,
    ),
    check('email_events_method_ck', sql`${t.method} in ('rule', 'model')`),
  ],
);

/** undo_log (user, T-504). Retention: 30 days. */
export const undoLog = pgTable(
  'undo_log',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    emailEventId: uuid('email_event_id').references(() => emailEvents.id), // S1
    action: text('action').notNull(), // S1
    labelsBefore: jsonb('labels_before'), // S1
    labelsAfter: jsonb('labels_after'), // S1
    undoneAt: timestamp('undone_at', TZ), // S1
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    index('undo_log_email_event_id_idx').on(t.emailEventId),
    index('undo_log_user_idx').on(t.userId),
  ],
);
