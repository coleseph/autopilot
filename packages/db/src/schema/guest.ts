/** Domain: start chat (doc 21 section 5). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';
import { TZ, ciphertext, timestamps } from './columns.js';

/**
 * guest_starts (system, T-863). What a visitor without an account has told us, sealed under a key that
 * exists only in the shared key store. Retention: 24 hours after the last action (`last_seen_at`), at
 * once on request, or when claimed at sign-up. Only `autopilot_guest` reads it, one row at a time.
 */
export const guestStarts = pgTable(
  'guest_starts',
  {
    /** The guest id. No default: the key store record is made first. */
    id: uuid('id').primaryKey(), // S1
    encState: ciphertext('enc_state').notNull(), // S2 E
    noticeVersion: integer('notice_version').notNull(), // S0
    resumeNoticeVersion: integer('resume_notice_version'), // S0
    fileId: uuid('file_id'), // S1 P
    lastSeenAt: timestamp('last_seen_at', TZ).notNull().defaultNow(), // S0
    ...timestamps(),
  },
  (t) => [
    check('guest_starts_state_ck', sql`octet_length(${t.encState}) between 34 and 16384`),
    check(
      'guest_starts_notice_ck',
      sql`${t.noticeVersion} >= 1 and (${t.resumeNoticeVersion} is null or ${t.resumeNoticeVersion} >= 1)`,
    ),
    check('guest_starts_file_ck', sql`${t.fileId} is null or ${t.resumeNoticeVersion} is not null`),
    index('guest_starts_idle_idx').on(t.lastSeenAt),
  ],
);
