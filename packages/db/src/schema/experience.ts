/** Domain: experience (doc 04 section 3). Classes from docs/security/register/classification.py. */
import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { EMBEDDING_DIMENSIONS, TZ, pk, timestamps } from './columns.js';
import { users } from './identity.js';
import { files } from './storage.js';

/** experience_items (user, T-203). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const experienceItems = pgTable(
  'experience_items',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    employer: text('employer'), // S1 F
    title: text('title').notNull(), // S1 F
    startDate: date('start_date'), // S1
    endDate: date('end_date'), // S1
    location: text('location'), // S2
    employmentType: text('employment_type'), // S1
    sourceFileId: uuid('source_file_id').references(() => files.id), // S2 P
    ...timestamps(),
  },
  (t) => [index('experience_items_user_idx').on(t.userId)],
);

/** experience_facts (user, T-203). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const experienceFacts = pgTable(
  'experience_facts',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    experienceItemId: uuid('experience_item_id').references(() => experienceItems.id, {
      onDelete: 'cascade',
    }), // S1
    text: text('text'), // S1 F
    metricValue: doublePrecision('metric_value'), // S1
    metricUnit: text('metric_unit'), // S1
    tools: text('tools').array(), // S1 F
    sourceSpan: text('source_span'), // S1
    neverUse: boolean('never_use').default(false).notNull(), // S1
    isPublic: boolean('is_public').default(false).notNull(), // S1
    userVerifiedAt: timestamp('user_verified_at', TZ), // S1
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }), // S1 F
    ...timestamps(),
  },
  (t) => [
    index('experience_facts_user_idx').on(t.userId),
    index('experience_facts_item_idx').on(t.experienceItemId),
    index('experience_facts_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
  ],
);

/** projects (user, T-203). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const projects = pgTable(
  'projects',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    name: text('name').notNull(), // S1 F
    description: text('description'), // S1 F
    url: text('url'), // S1 F
    factIds: uuid('fact_ids').array(), // S1
    isPublic: boolean('is_public').default(false).notNull(), // S1
    ...timestamps(),
  },
  (t) => [index('projects_user_idx').on(t.userId)],
);

/** skills (user, T-203). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const skills = pgTable(
  'skills',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    name: text('name').notNull(), // S1 F
    level: text('level'), // S1
    years: integer('years'), // S1
    source: text('source'), // S1
    ...timestamps(),
  },
  (t) => [index('skills_user_idx').on(t.userId)],
);

/** voice_profile (user, T-209). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const voiceProfile = pgTable(
  'voice_profile',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    sampleFileIds: uuid('sample_file_ids').array(), // S1 P
    styleFeatures: jsonb('style_features'), // S1 F
    bannedPhrases: text('banned_phrases').array(), // S1 F
    ...timestamps(),
  },
  (t) => [index('voice_profile_user_idx').on(t.userId)],
);
