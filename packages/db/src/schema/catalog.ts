/** Domain: catalog (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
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
