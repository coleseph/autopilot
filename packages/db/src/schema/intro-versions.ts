/** Domain: coach, introduction answers (T-846). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { pk, timestamps } from './columns.js';
import { users } from './identity.js';

/**
 * intro_versions (user, T-846). The person's saved introduction answers, one row per version, kept
 * per profile (a label the person chooses, such as "product roles"). A drafted version cites facts
 * or carries the person's own words; an edited version is the person's text and is never sent to a
 * model or used in tailoring. Retention: until the user deletes it or the account (crypto-shred,
 * D-16). Free text may contain special-category details the user chose to write; excluded from
 * analytics.
 */
export const introVersions = pgTable(
  'intro_versions',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    kind: text('kind').notNull(), // S1
    profileKey: text('profile_key').notNull(), // S1 F
    pieces: jsonb('pieces').notNull(), // S1 F
    spokenText: text('spoken_text').notNull(), // S1 F
    seconds: integer('seconds').notNull(), // S1
    factIds: uuid('fact_ids').array().notNull(), // S1
    edited: boolean('edited').default(false).notNull(), // S1
    promptVersion: text('prompt_version'), // S0
    ...timestamps(),
  },
  (t) => [
    index('intro_versions_user_idx').on(t.userId),
    index('intro_versions_user_kind_idx').on(t.userId, t.kind, t.profileKey),
    uniqueIndex('intro_versions_id_user_key').on(t.id, t.userId),
    check(
      'intro_versions_kind_ck',
      sql`${t.kind} in ('intro_30', 'intro_90', 'fair_table', 'why_company', 'why_leaving', 'gap', 'career_change')`,
    ),
    check('intro_versions_profile_ck', sql`char_length(${t.profileKey}) between 1 and 40`),
    check('intro_versions_text_ck', sql`char_length(${t.spokenText}) between 1 and 4000`),
    check('intro_versions_seconds_ck', sql`${t.seconds} between 1 and 600`),
    check(
      'intro_versions_cites_ck',
      sql`${t.edited} or cardinality(${t.factIds}) > 0 or ${t.kind} in ('why_leaving', 'gap', 'career_change', 'why_company')`,
    ),
  ],
);

/**
 * intro_requests (user, T-846). One request to draft an answer: the kind, the profile label, the
 * job it is for, and what the person typed in their own words while the worker builds it. The words
 * are cleared the moment the worker finishes, and the row is purged after 30 days. The outbox and
 * the workflow carry the request id only.
 */
export const introRequests = pgTable(
  'intro_requests',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    kind: text('kind').notNull(), // S1
    profileKey: text('profile_key').notNull(), // S1 F
    jobId: uuid('job_id'), // S0
    ownWords: text('own_words').array().notNull(), // S2 F
    status: text('status').default('queued').notNull(), // S1
    refusal: text('refusal'), // S1
    versionId: uuid('version_id'), // S1
    ...timestamps(),
  },
  (t) => [
    index('intro_requests_user_idx').on(t.userId, t.createdAt),
    check(
      'intro_requests_kind_ck',
      sql`${t.kind} in ('intro_30', 'intro_90', 'fair_table', 'why_company', 'why_leaving', 'gap', 'career_change')`,
    ),
    check(
      'intro_requests_status_ck',
      sql`${t.status} in ('queued', 'ready', 'off_length', 'refused', 'failed')`,
    ),
    check('intro_requests_profile_ck', sql`char_length(${t.profileKey}) between 1 and 40`),
    check('intro_requests_words_ck', sql`cardinality(${t.ownWords}) <= 4`),
  ],
);
