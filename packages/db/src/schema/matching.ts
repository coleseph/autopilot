/** Domain: matching (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  smallint,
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
import { pk, timestamps, TZ } from './columns.js';
import { jobs } from './discovery.js';
import { users } from './identity.js';
import { profiles } from './profiles.js';

/** matches (user, T-309). Retention: until job closes + 1 year. */
export const matches = pgTable(
  'matches',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    profileId: uuid('profile_id').references(() => profiles.id, { onDelete: 'cascade' }), // S1
    jobId: uuid('job_id').references(() => jobs.id), // S0
    score: doublePrecision('score'), // S1
    components: jsonb('components'), // S1
    explanation: text('explanation'), // S1 F
    lane: text('lane'), // S1
    laneReasons: text('lane_reasons').array(), // S1
    policyVersion: text('policy_version').notNull(), // S1
    weightsVersion: text('weights_version'), // S1
    status: text('status').notNull(), // S1
    skipReason: text('skip_reason'), // S1 F
    /** T-852: the user kept this job for later; independent of status. */
    savedAt: timestamp('saved_at', TZ), // S1
    /** T-852: when the user skipped it; a skip can be undone for 30 days. */
    skippedAt: timestamp('skipped_at', TZ), // S1
    /** T-979: what the stored model answer was about (a hash of what the model read); S1, never logged. */
    rerankKey: text('rerank_key'), // S1
    /** T-979: tries for this key that brought no answer; null or 0 once there is an answer. */
    rerankTries: smallint('rerank_tries'), // S1
    /** T-979: when the last try was, on the database clock. */
    rerankTriedAt: timestamp('rerank_tried_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('matches_job_id_idx').on(t.jobId),

    uniqueIndex('matches_profile_job_key').on(t.profileId, t.jobId),
    index('matches_user_profile_score_idx').on(t.userId, t.profileId, t.score),
    index('matches_queue_idx')
      .on(t.userId, t.profileId, t.score.desc(), t.jobId)
      .where(sql`status = 'scored' and score is not null`),
    check('matches_lane_ck', sql`${t.lane} in ('auto', 'one_tap', 'manual')`),
    check(
      'matches_rerank_tries_ck',
      sql`${t.rerankTries} is null or ${t.rerankTries} between 0 and 3`,
    ),
  ],
);

/**
 * posting_reports (user, CO-16 TM-DSC-02). Retention: with the job. One row per user per posting
 * the user reported as a scam or otherwise bad. The reason is a closed list; the note is the
 * user's own words (at most 500 characters), read only by that user and by the review process
 * through support access. A report hides the posting for this user.
 */
export const postingReports = pgTable(
  'posting_reports',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }), // S0
    reason: text('reason').notNull(), // S1
    note: text('note'), // S1 F
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('posting_reports_user_job_key').on(t.userId, t.jobId),
    index('posting_reports_job_idx').on(t.jobId),
    check(
      'posting_reports_reason_ck',
      sql`${t.reason} in ('scam', 'fake_company', 'asks_for_payment', 'other')`,
    ),
    check('posting_reports_note_ck', sql`${t.note} is null or char_length(${t.note}) <= 500`),
  ],
);

/**
 * posting_report_flags (global, CO-16). Retention: with the job. How many distinct users have
 * reported a posting, kept by a trigger on posting_reports so nobody reads across users, and how many
 * of them were established accounts (CO-26): only those count toward the flag. A row
 * with `flagged_at` set is queued for human review; the posting is never deleted automatically.
 * It holds a count and a timestamp, no user id.
 */
export const postingReportFlags = pgTable(
  'posting_report_flags',
  {
    id: pk(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }), // S0
    reportCount: integer('report_count').notNull(), // S0
    establishedCount: integer('established_count').notNull().default(0), // S0
    flaggedAt: timestamp('flagged_at', TZ), // S0
    /**
     * CO-16 part 2: the automatic scam flag, apart from the user reports. Signal codes only; the
     * feed hides the job while it is flagged and not cleared. Written by app_posting_auto_flag.
     */
    autoSignals: text('auto_signals').array(), // S0
    autoFlaggedAt: timestamp('auto_flagged_at', TZ), // S0
    autoClearedAt: timestamp('auto_cleared_at', TZ), // S0
    autoContentHash: text('auto_content_hash'), // S0
    /** Who cleared the flag, the ticket and the closed-list reason (support_clear_posting_flag); meaningful only while autoClearedAt is set. */
    autoClearedBy: uuid('auto_cleared_by'), // S1
    autoClearedRef: text('auto_cleared_ref'), // S1
    autoClearedReason: text('auto_cleared_reason'), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('posting_report_flags_job_key').on(t.jobId),
    check(
      'posting_report_flags_count_ck',
      sql`${t.reportCount} >= 1 OR ${t.autoFlaggedAt} IS NOT NULL`,
    ),
    check(
      'posting_report_flags_auto_ck',
      sql`(${t.autoFlaggedAt} IS NULL AND ${t.autoSignals} IS NULL AND ${t.autoClearedAt} IS NULL AND ${t.autoContentHash} IS NULL) OR (${t.autoFlaggedAt} IS NOT NULL AND ${t.autoContentHash} IS NOT NULL AND cardinality(${t.autoSignals}) BETWEEN 1 AND 5 AND ${t.autoSignals} <@ ARRAY['payment_request', 'off_platform_contact', 'apply_host_mismatch', 'pay_above_band', 'free_mail_contact']::text[])`,
    ),
    check(
      'posting_report_flags_cleared_ck',
      sql`(${t.autoClearedBy} IS NULL AND ${t.autoClearedRef} IS NULL AND ${t.autoClearedReason} IS NULL) OR (${t.autoClearedBy} IS NOT NULL AND ${t.autoClearedRef} ~ '^[A-Za-z0-9-]{1,40}$' AND ${t.autoClearedReason} IN ('not_scam', 'legitimate_employer', 'false_signal', 'duplicate_review'))`,
    ),
    check(
      'posting_report_flags_established_ck',
      sql`${t.establishedCount} >= 0 and ${t.establishedCount} <= ${t.reportCount}`,
    ),
  ],
);
