/** Domain: answers (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, ciphertext, pk, timestamps } from './columns.js';
import { questionIntents } from './catalog.js';
import { applications } from './applying.js';
import { users } from './identity.js';
import { companies } from './discovery.js';

/** answers (user, T-206). Retention: until the user deletes it or the account (crypto-shred, D-16). Viewing or changing an S3 answer writes an audit event (T-206). */
export const answers = pgTable(
  'answers',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    intentId: uuid('intent_id').references(() => questionIntents.id), // S0
    value: text('value'), // S2
    encValue: ciphertext('enc_value'), // S3 EN
    source: text('source'), // S1
    factIds: uuid('fact_ids').array(), // S1
    confirmedAt: timestamp('confirmed_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('answers_user_intent_key').on(t.userId, t.intentId),
    check('answers_one_value_ck', sql`num_nonnulls(${t.value}, ${t.encValue}) <= 1`),
    check('answers_source_ck', sql`${t.source} in ('user', 'pack', 'composed')`),
  ],
);

/** question_observations (user, T-205). Retention: 18 months, then aggregated. Promotion to a global exemplar strips the user link and needs review (AB-16). */
export const questionObservations = pgTable(
  'question_observations',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id'), // S1
    ats: text('ats').notNull(), // S0
    rawText: text('raw_text'), // S1 UF
    normalizedText: text('normalized_text'), // S1 UF
    intentId: uuid('intent_id').references(() => questionIntents.id), // S0
    confidence: doublePrecision('confidence'), // S1
    method: text('method'), // S1
    ...timestamps(),
  },
  (t) => [
    index('question_observations_user_idx').on(t.userId),
    check(
      'question_observations_method_ck',
      sql`${t.method} in ('lexicon', 'embedding', 'model', 'user')`,
    ),
  ],
);

/** application_answers (user, T-404). One row per form field of an application: a stored reference, a derived or composed value, or a needs-you outcome. Retention: with the application. S3 values are never stored here, only references. */
export const applicationAnswers = pgTable(
  'application_answers',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }), // S1
    fieldSignature: text('field_signature').notNull(), // S0
    intentKey: text('intent_key'), // S0
    decision: text('decision').notNull(), // S1
    status: text('status').notNull().default('pending'), // S1
    answerRef: text('answer_ref'), // S1
    value: text('value'), // S2 F
    factIds: uuid('fact_ids').array(), // S1
    validatorReport: jsonb('validator_report'), // S1 F
    promptVersion: text('prompt_version'), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('application_answers_field_key').on(t.applicationId, t.fieldSignature),
    index('application_answers_user_idx').on(t.userId),
    check(
      'application_answers_decision_ck',
      sql`${t.decision} in ('stored', 'derive', 'compose_text', 'skip_optional', 'needs_you')`,
    ),
    check(
      'application_answers_status_ck',
      sql`${t.status} in ('pending', 'ready', 'needs_you', 'superseded')`,
    ),
    check('application_answers_one_value_ck', sql`num_nonnulls(${t.answerRef}, ${t.value}) <= 1`),
    // AC 2 in the database: a ready composed answer cites at least one fact.
    check(
      'application_answers_composed_facts_ck',
      sql`${t.decision} <> 'compose_text' or ${t.status} <> 'ready' or coalesce(cardinality(${t.factIds}), 0) >= 1`,
    ),
  ],
);

/**
 * field_mapping_confirmations (user, T-956 section 5). Retention: with the account. The person
 * confirmed which intent a question (by question key) asks; the matcher trusts it for this user.
 */
export const fieldMappingConfirmations = pgTable(
  'field_mapping_confirmations',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    questionKey: text('question_key').notNull(), // S0
    intentKey: text('intent_key').notNull(), // S0
    confirmedAt: timestamp('confirmed_at', TZ).notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    unique('field_mapping_confirmations_key').on(t.userId, t.questionKey),
    check(
      'field_mapping_confirmations_qkey_ck',
      sql`${t.questionKey} ~ '^q1:[a-z_]+:' and length(${t.questionKey}) <= 300`,
    ),
    check('field_mapping_confirmations_intent_ck', sql`${t.intentKey} ~ '^[a-z][a-z0-9_]{0,63}$'`),
  ],
);

/**
 * question_answers (user, T-956 section 5). Retention: until the user deletes it or the account.
 * The answer to a plain question, under its question key. `value` is S2: redacted in logs, never in
 * an audit event. A risky or S3-looking question is never saved (intents questionAnswerVerdict). A
 * long answer is used again only at `companyId` unless `reuseEverywhere` (build condition 7).
 */
export const questionAnswers = pgTable(
  'question_answers',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    questionKey: text('question_key').notNull(), // S0
    family: text('family').notNull(), // S0
    value: text('value').notNull(), // S2 F
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }), // S1
    reuseEverywhere: boolean('reuse_everywhere').notNull().default(false), // S1
    confirmedAt: timestamp('confirmed_at', TZ).notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    unique('question_answers_key').on(t.userId, t.questionKey, t.companyId),
    index('question_answers_lookup_idx').on(t.userId, t.questionKey),
    index('question_answers_company_idx').on(t.companyId),
    check(
      'question_answers_qkey_ck',
      sql`${t.questionKey} ~ '^q1:[a-z_]+:' and length(${t.questionKey}) <= 300`,
    ),
    check(
      'question_answers_family_ck',
      sql`${t.family} in ('text', 'long_text', 'single', 'multi', 'boolean')`,
    ),
    check(
      'question_answers_family_key_ck',
      sql`split_part(${t.questionKey}, ':', 2) = ${t.family}`,
    ),
    check('question_answers_value_ck', sql`length(btrim(${t.value})) between 1 and 10000`),
  ],
);
