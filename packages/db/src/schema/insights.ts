/** Domain: insights (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { pk, timestamps } from './columns.js';
import { applications } from './applying.js';
import { titleFamilies } from './catalog.js';
import { users } from './identity.js';
import { profileResumeVariants, profiles } from './profiles.js';

/** outcome_facts (user, T-507). Retention: until the user deletes it or the account (crypto-shred, D-16). Cross-user aggregates (if ever) need k-anonymity >= 20 and an ADR. */
export const outcomeFacts = pgTable(
  'outcome_facts',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id').references(() => applications.id, {
      onDelete: 'cascade',
    }), // S1
    profileId: uuid('profile_id').references(() => profiles.id, { onDelete: 'cascade' }), // S1
    lane: text('lane'), // S1
    titleFamilyId: uuid('title_family_id').references(() => titleFamilies.id), // S0
    fitBand: text('fit_band'), // S1
    source: text('source'), // S1
    postingAgeDays: integer('posting_age_days'), // S1
    resumeVariantId: uuid('resume_variant_id').references(() => profileResumeVariants.id), // S1
    coverLetter: boolean('cover_letter'), // S1
    response: text('response'), // S1
    timeToResponseH: integer('time_to_response_h'), // S1
    stageReached: text('stage_reached'), // S1
    ...timestamps(),
  },
  (t) => [
    index('outcome_facts_application_id_idx').on(t.applicationId),
    index('outcome_facts_profile_id_idx').on(t.profileId),
    index('outcome_facts_resume_variant_id_idx').on(t.resumeVariantId),

    index('outcome_facts_user_idx').on(t.userId),
    check('outcome_facts_lane_ck', sql`${t.lane} in ('auto', 'one_tap', 'manual')`),
  ],
);

/** recommendations (user, T-507). Retention: 1 year. */
export const recommendations = pgTable(
  'recommendations',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    ruleKey: text('rule_key').notNull(), // S1
    payload: jsonb('payload'), // S1
    statsPayload: jsonb('stats_payload'), // S1
    narrative: text('narrative'), // S1 F
    status: text('status').notNull(), // S1
    ...timestamps(),
  },
  (t) => [index('recommendations_user_idx').on(t.userId)],
);
