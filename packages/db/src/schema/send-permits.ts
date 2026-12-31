/** Domain: applying (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { autoAttempts } from './applying.js';
import { TZ, pk, timestamps } from './columns.js';
import { users } from './identity.js';

/**
 * send_permits (user, T-957 D4). Retention: with the attempt. One row per permit the extension asked for: only
 * its hash, bound to one attempt, browser, host and path, valid for 60 seconds and used once. A
 * guard trigger keeps everything but the state immutable and every final state final.
 */
export const sendPermits = pgTable(
  'send_permits',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    attemptId: uuid('attempt_id')
      .notNull()
      .references(() => autoAttempts.id, { onDelete: 'cascade' }), // S1
    pairingId: uuid('pairing_id').notNull(), // S1
    permitHash: text('permit_hash').notNull(), // S2
    targetHost: text('target_host').notNull(), // S0
    pathPrefix: text('path_prefix').notNull(), // S1
    env: text('env').notNull(), // S0
    /** The bot-check class the server saw when it issued the permit (T-959's pilot record reads it). */
    checkClass: text('check_class').notNull(), // S0
    state: text('state').default('issued').notNull(), // S1
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    usedAt: timestamp('used_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('send_permits_user_id_idx').on(t.userId),
    index('send_permits_attempt_idx').on(t.attemptId),
    uniqueIndex('send_permits_issued_key')
      .on(t.attemptId)
      .where(sql`${t.state} = 'issued'`),
    check('send_permits_hash_ck', sql`${t.permitHash} ~ '^[0-9a-f]{64}$'`),
    check('send_permits_state_ck', sql`${t.state} in ('issued', 'used', 'revoked', 'expired')`),
    check('send_permits_check_class_ck', sql`${t.checkClass} in ('none', 'passive')`),
    check('send_permits_used_ck', sql`(${t.state} = 'used') = (${t.usedAt} is not null)`),
    check('send_permits_life_ck', sql`${t.expiresAt} <= ${t.createdAt} + interval '60 seconds'`),
  ],
);
