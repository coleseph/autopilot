/** Domain: onboarding (T-208, docs/plan/07_UX_SPEC.md section 1). */
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
import { users } from './identity.js';

/** onboarding_steps (user, T-208). One row per recorded step; the resume position is derived from these. Retention: with the account. */
export const onboardingSteps = pgTable(
  'onboarding_steps',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    step: text('step').notNull(), // S1
    outcome: text('outcome').notNull(), // S1
    completedAt: timestamp('completed_at', TZ).defaultNow().notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_steps_user_step_key').on(t.userId, t.step),
    index('onboarding_steps_user_idx').on(t.userId),
    check(
      'onboarding_steps_step_ck',
      sql`${t.step} in ('titles', 'profile', 'resume', 'fact_review', 'standard_questions', 'title_pack', 'targets', 'autonomy', 'send_approval', 'inbox', 'extension', 'first_results')`,
    ),
    check('onboarding_steps_outcome_ck', sql`${t.outcome} in ('done', 'skipped')`),
  ],
);
