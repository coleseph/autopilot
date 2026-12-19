/** Domain: matching (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  check,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { pk, timestamps } from './columns.js';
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
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('matches_profile_job_key').on(t.profileId, t.jobId),
    index('matches_user_profile_score_idx').on(t.userId, t.profileId, t.score),
    index('matches_queue_idx')
      .on(t.userId, t.profileId, t.score.desc(), t.jobId)
      .where(sql`status = 'scored' and score is not null`),
    check('matches_lane_ck', sql`${t.lane} in ('auto', 'one_tap', 'manual')`),
  ],
);
