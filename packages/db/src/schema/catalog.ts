/** Domain: catalog (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { pk, timestamps } from './columns.js';

/** title_families (global, T-201). Retention: versioned. */
export const titleFamilies = pgTable(
  'title_families',
  {
    id: pk(),
    name: text('name').notNull(), // S0
    /** Market scope per D-14: 'tech' | 'tech-adjacent' | 'other'. */
    track: text('track'), // S0
    ...timestamps(),
  },
  (t) => [uniqueIndex('title_families_name_key').on(t.name)],
);

/** title_catalog (global, T-201). Retention: versioned. */
export const titleCatalog = pgTable(
  'title_catalog',
  {
    id: pk(),
    title: text('title').notNull(), // S0
    normalized: text('normalized'), // S0
    onetCode: text('onet_code'), // S0
    // Every title belongs to a family (T-201 AC2).
    familyId: uuid('family_id')
      .notNull()
      .references(() => titleFamilies.id), // S0
    synonyms: jsonb('synonyms'), // S0
    source: text('source'), // S0
    attribution: text('attribution'), // S0
    ...timestamps(),
  },
  (t) => [
    index('title_catalog_normalized_idx').on(t.normalized),
    index('title_catalog_normalized_trgm_idx').using('gin', sql`${t.normalized} gin_trgm_ops`),
    index('title_catalog_family_idx').on(t.familyId),
    unique('title_catalog_title_source_key')
      .on(t.normalized, t.source, t.onetCode)
      .nullsNotDistinct(),
  ],
);

/** seniority_levels (global, T-201). Retention: versioned. */
export const seniorityLevels = pgTable(
  'seniority_levels',
  {
    id: pk(),
    key: text('key').notNull(), // S0
    label: text('label').notNull(), // S0
    rank: integer('rank'), // S0
    track: text('track'), // S0
    ...timestamps(),
  },
  (t) => [uniqueIndex('seniority_levels_key_key').on(t.key)],
);

/** question_intents (global, T-205). Retention: versioned; never deleted. */
export const questionIntents = pgTable(
  'question_intents',
  {
    id: pk(),
    key: text('key').notNull(), // S0
    version: integer('version'), // S0
    label: text('label').notNull(), // S0
    riskClass: text('risk_class'), // S0
    sensitivity: text('sensitivity'), // S0
    answerType: text('answer_type'), // S0
    inheritanceRule: text('inheritance_rule'), // S0
    exemplars: jsonb('exemplars'), // S0
    ...timestamps(),
  },
  (t) => [uniqueIndex('question_intents_key_version_key').on(t.key, t.version)],
);

/** intent_lexicon (global, T-205). Retention: versioned. */
export const intentLexicon = pgTable(
  'intent_lexicon',
  {
    id: pk(),
    intentId: uuid('intent_id').references(() => questionIntents.id), // S0
    pattern: text('pattern'), // S0
    kind: text('kind').notNull(), // S0
    weight: doublePrecision('weight'), // S0
    version: integer('version'), // S0
    ...timestamps(),
  },
  (t) => [index('intent_lexicon_intent_idx').on(t.intentId)],
);

/** title_family_question_packs (global, T-207). Retention: versioned. */
export const titleFamilyQuestionPacks = pgTable(
  'title_family_question_packs',
  {
    id: pk(),
    familyId: uuid('family_id').references(() => titleFamilies.id), // S0
    intentId: uuid('intent_id').references(() => questionIntents.id), // S0
    promptText: text('prompt_text'), // S0
    helpText: text('help_text'), // S0
    answerType: text('answer_type'), // S0
    position: integer('position'), // S0
    version: integer('version'), // S0
    ...timestamps(),
  },
  (t) => [index('title_family_question_packs_family_idx').on(t.familyId)],
);

/** sponsorship_signals (global, T-855): public, dated counts from the Labor Department's disclosure files. Retention: versioned. */
export const sponsorshipSignals = pgTable(
  'sponsorship_signals',
  {
    id: pk(),
    employerId: text('employer_id').notNull(), // S0
    employerKey: text('employer_key').notNull(), // S0
    name: text('name').notNull(), // S0
    fiscalYear: integer('fiscal_year').notNull(), // S0
    certified: integer('certified').notNull(), // S0
    kinds: jsonb('kinds').$type<{ group: string; label: string; count: number }[]>().notNull(), // S0
    fileName: text('file_name').notNull(), // S0
    fileUrl: text('file_url').notNull(), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('sponsorship_signals_employer_year_key').on(t.employerId, t.fiscalYear),
    index('sponsorship_signals_key_idx').on(t.employerKey),
    check(
      'sponsorship_signals_count_ck',
      sql`${t.certified} > 0 and ${t.fiscalYear} between 2000 and 2100`,
    ),
    check(
      'sponsorship_signals_kinds_ck',
      sql`jsonb_typeof(${t.kinds}) = 'array' and jsonb_array_length(${t.kinds}) <= 3`,
    ),
    check('sponsorship_signals_url_ck', sql`${t.fileUrl} ~ '^https://[a-z0-9.-]+/'`),
  ],
);

/** sponsorship_flags (global, T-855 AC 2): "this company is not this employer", with no person. Retention: versioned. */
export const sponsorshipFlags = pgTable(
  'sponsorship_flags',
  {
    id: pk(),
    companyKey: text('company_key').notNull(), // S0
    employerId: text('employer_id').notNull(), // S0
    state: text('state').$type<'open' | 'wrong' | 'kept'>().notNull().default('open'), // S0
    reports: integer('reports').notNull().default(1), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('sponsorship_flags_pair_key').on(t.companyKey, t.employerId),
    check('sponsorship_flags_state_ck', sql`${t.state} in ('open', 'wrong', 'kept')`),
    check('sponsorship_flags_reports_ck', sql`${t.reports} >= 1`),
  ],
);
