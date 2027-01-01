/** Domain: experience (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { EMBEDDING_DIMENSIONS, TZ, ciphertext, pk, timestamps, wrappedKey } from './columns.js';
import { users } from './identity.js';
import { files } from './storage.js';

/** Closed status and error enums for resume imports (docs/design/T-203.md sections 2.1 and 3.3). */
export const RESUME_IMPORT_STATUSES = [
  'queued',
  'extracting',
  'parsing',
  'merging',
  'review',
  'done',
  'failed',
] as const;
export const RESUME_IMPORT_ERRORS = [
  'file_not_ready',
  'unsupported_file',
  'extraction_failed',
  'extraction_timeout',
  'encrypted_pdf',
  'scanned_pdf_no_text',
  'xml_entity_rejected',
  'empty_text',
  'too_long',
  'parse_failed',
  'parse_unusable',
  'budget_exceeded',
] as const;
const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** resume_imports (user, T-203). One parse of one resume file; spans of resume facts point into its text. */
export const resumeImports = pgTable(
  'resume_imports',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    fileId: uuid('file_id').references(() => files.id, { onDelete: 'set null' }), // S2 P
    status: text('status').notNull().default('queued'), // S1
    errorCode: text('error_code'), // S1
    extractorVersion: text('extractor_version'), // S1
    textSha256: text('text_sha256'), // S1
    encExtractedText: ciphertext('enc_extracted_text'), // S2 EFU
    /** The per-import staging key wrapped by the import CMK while the text is staged (S2 K). */
    wrappedKey: wrappedKey('wrapped_key'), // S2 K
    /** When the text was staged; the workflow purges staged text 24 hours later. */
    stagedAt: timestamp('staged_at', TZ), // S1
    textLength: integer('text_length'), // S1
    nameCheck: text('name_check'), // S1
    stats: jsonb('stats'), // S1
    promptVersion: text('prompt_version'), // S1
    ...timestamps(),
  },
  (t) => [
    index('resume_imports_file_id_idx').on(t.fileId),

    index('resume_imports_user_idx').on(t.userId),
    uniqueIndex('resume_imports_user_file_key')
      .on(t.userId, t.fileId)
      .where(sql`${t.fileId} is not null`),
    index('resume_imports_user_text_idx').on(t.userId, t.textSha256),
    check(
      'resume_imports_staging_ck',
      sql`(${t.wrappedKey} is null) = (${t.stagedAt} is null) and (${t.wrappedKey} is null or ${t.encExtractedText} is not null)`,
    ),
    check('resume_imports_status_ck', sql`${t.status} in (${inList(RESUME_IMPORT_STATUSES)})`),
    check(
      'resume_imports_error_code_ck',
      sql`${t.errorCode} is null or ${t.errorCode} in (${inList(RESUME_IMPORT_ERRORS)})`,
    ),
    check(
      'resume_imports_name_check_ck',
      sql`${t.nameCheck} is null or ${t.nameCheck} in ('match', 'mismatch', 'not_found')`,
    ),
  ],
);

/** Closed enums of the draft in "start without a resume" (docs/design/T-741.md D1). */
export const EXPERIENCE_NOTE_LABELS = [
  'class_project',
  'part_time_job',
  'club',
  'volunteering',
  'other',
] as const;
export const EXPERIENCE_NOTE_STATUSES = ['reading', 'question', 'ready', 'failed'] as const;
export const EXPERIENCE_NOTE_ERRORS = ['nothing_found', 'read_failed', 'over_budget'] as const;

/**
 * experience_notes (user, T-741). The one open draft of a person who describes their experience in
 * their own words. The screened words and what was read from them are S2, encrypted under a key of the
 * note's own (the API makes it, the general worker opens it; ADR-0026 amendment). Nothing here enters
 * the experience bank: confirming writes the entry and facts and deletes this row in one transaction.
 * Kept 24 hours at most (workflow.experience_note_purge, and the retention rule as the second net).
 */
export const experienceNotes = pgTable(
  'experience_notes',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    label: text('label').notNull(), // S1
    status: text('status').notNull().default('reading'), // S1
    round: integer('round').notNull().default(1), // S1
    asked: text('asked'), // S1
    errorCode: text('error_code'), // S1
    encText: ciphertext('enc_text').notNull(), // S2 EFU
    encReading: ciphertext('enc_reading'), // S2 EFU
    wrappedKey: wrappedKey('wrapped_key').notNull(), // S2 K
    promptVersion: text('prompt_version'), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('experience_notes_user_key').on(t.userId),
    check('experience_notes_label_ck', sql`${t.label} in (${inList(EXPERIENCE_NOTE_LABELS)})`),
    check('experience_notes_status_ck', sql`${t.status} in (${inList(EXPERIENCE_NOTE_STATUSES)})`),
    check('experience_notes_round_ck', sql`${t.round} in (1, 2)`),
    check('experience_notes_asked_ck', sql`${t.asked} is null or ${t.asked} in ('did', 'result')`),
    check(
      'experience_notes_error_ck',
      sql`(${t.status} = 'failed') = (${t.errorCode} is not null) and (${t.errorCode} is null or ${t.errorCode} in (${inList(EXPERIENCE_NOTE_ERRORS)}))`,
    ),
  ],
);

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
    kind: text('kind').notNull().default('role'), // S1
    origin: text('origin').notNull().default('user'), // S1
    sourceImportId: uuid('source_import_id').references(() => resumeImports.id, {
      onDelete: 'set null',
    }), // S1
    headerStart: integer('header_start'), // S1
    headerEnd: integer('header_end'), // S1
    matchKey: text('match_key'), // S1 F
    startPrecision: text('start_precision'), // S1
    endPrecision: text('end_precision'), // S1
    isCurrent: boolean('is_current').notNull().default(false), // S1
    aboutWorkHash: text('about_work_hash'), // S1
    ...timestamps(),
  },
  (t) => [
    index('experience_items_source_file_id_idx').on(t.sourceFileId),
    index('experience_items_source_import_id_idx').on(t.sourceImportId),

    index('experience_items_user_idx').on(t.userId),
    index('experience_items_user_match_idx').on(t.userId, t.matchKey),
    check(
      'experience_items_kind_ck',
      sql`${t.kind} in ('role', 'education', 'volunteer', 'project')`,
    ),
    check('experience_items_origin_ck', sql`${t.origin} in ('resume', 'user')`),
    check(
      'experience_items_header_span_ck',
      sql`(${t.headerStart} is null and ${t.headerEnd} is null) or (${t.headerStart} is not null and ${t.headerEnd} is not null and ${t.headerStart} >= 0 and ${t.headerEnd} > ${t.headerStart})`,
    ),
    check(
      'experience_items_precision_ck',
      sql`coalesce(${t.startPrecision}, 'year') in ('year', 'month') and coalesce(${t.endPrecision}, 'year') in ('year', 'month')`,
    ),
  ],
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
    origin: text('origin').notNull().default('user'), // S1
    sourceImportId: uuid('source_import_id').references(() => resumeImports.id, {
      onDelete: 'set null',
    }), // S1
    spanStart: integer('span_start'), // S1
    spanEnd: integer('span_end'), // S1
    textHash: text('text_hash'), // S1
    aboutWorkHash: text('about_work_hash'), // S1
    userEditedAt: timestamp('user_edited_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('experience_facts_source_import_id_idx').on(t.sourceImportId),

    index('experience_facts_user_idx').on(t.userId),
    index('experience_facts_item_idx').on(t.experienceItemId),
    index('experience_facts_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('experience_facts_dedupe_idx').on(t.userId, t.experienceItemId, t.textHash),
    check('experience_facts_origin_ck', sql`${t.origin} in ('resume', 'user')`),
    // AC 1 in the database: a resume fact cannot exist without a span into its import's text.
    check(
      'experience_facts_resume_span_ck',
      sql`${t.origin} <> 'resume' or (${t.sourceImportId} is not null and ${t.spanStart} is not null and ${t.spanEnd} is not null and ${t.spanStart} >= 0 and ${t.spanEnd} > ${t.spanStart})`,
    ),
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
    sourceImportId: uuid('source_import_id').references(() => resumeImports.id, {
      onDelete: 'set null',
    }), // S1
    ...timestamps(),
  },
  (t) => [
    index('projects_source_import_id_idx').on(t.sourceImportId),
    index('projects_user_idx').on(t.userId),
  ],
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
    sourceImportId: uuid('source_import_id').references(() => resumeImports.id, {
      onDelete: 'set null',
    }), // S1
    ...timestamps(),
  },
  (t) => [
    index('skills_source_import_id_idx').on(t.sourceImportId),

    index('skills_user_idx').on(t.userId),
    uniqueIndex('skills_user_name_key').on(t.userId, sql`lower(${t.name})`),
  ],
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
