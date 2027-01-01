/**
 * The person's current employer and whether to apply there (T-998, docs/plan/08 T-998). One row per
 * employer named, with the answer, and one stored state for "no employer now". No row means the
 * question has not been asked: the send gate refuses every automatic send until there is one, and an
 * unanswered question is never read as "no". The name is S2 and never_llm (register).
 */
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { pk, timestamps } from './columns.js';
import { companies } from './discovery.js';
import { users } from './identity.js';

/** employer_answers (user, T-998). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const employerAnswers = pgTable(
  'employer_answers',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    kind: text('kind').notNull(), // S1
    answer: text('answer'), // S1
    employerName: text('employer_name'), // S2
    nameKey: text('name_key'), // S2
    companyId: uuid('company_id').references(() => companies.id, { onDelete: 'set null' }), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('employer_answers_user_name_key')
      .on(t.userId, t.nameKey)
      .where(sql`kind = 'employer'`),
    uniqueIndex('employer_answers_user_none_key')
      .on(t.userId)
      .where(sql`kind = 'none'`),
    index('employer_answers_user_idx').on(t.userId),
    index('employer_answers_company_idx').on(t.companyId),
    check('employer_answers_kind_ck', sql`${t.kind} in ('employer', 'none')`),
    check('employer_answers_answer_ck', sql`${t.answer} in ('never', 'usual', 'left')`),
    check(
      'employer_answers_shape_ck',
      sql`(${t.kind} = 'employer' and ${t.answer} is not null and ${t.employerName} is not null and ${t.nameKey} is not null)
        or (${t.kind} = 'none' and ${t.answer} is null and ${t.employerName} is null and ${t.nameKey} is null and ${t.companyId} is null)`,
    ),
  ],
);
