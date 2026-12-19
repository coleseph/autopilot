/** Domain: discovery (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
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
import { EMBEDDING_DIMENSIONS, TZ, pk, timestamps } from './columns.js';
import { titleCatalog } from './catalog.js';
import { users } from './identity.js';

/** Keys every terms_flags object must carry (T-301; full shape is TermsFlagsSchema in contracts). */
const termsFlagsCheck = (col: AnyPgColumn) =>
  sql`jsonb_typeof(${col}) = 'object' and ${col} ?& array['v', 'source', 'access', 'automatedApply', 'attributionRequired', 'rawRetentionDays', 'reviewedAt']`;

/** job_sources (global, T-301). Retention: kept. */
export const jobSources = pgTable(
  'job_sources',
  {
    id: pk(),
    key: text('key').notNull(), // S0
    name: text('name').notNull(), // S0
    termsFlags: jsonb('terms_flags').notNull(), // S0
    licenceNote: text('licence_note'), // S0
    enabled: boolean('enabled').default(true).notNull(), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('job_sources_key_key').on(t.key),
    check('job_sources_terms_flags_ck', termsFlagsCheck(t.termsFlags)),
  ],
);

/** companies (global, T-304). Retention: kept; retired flag. */
export const companies = pgTable(
  'companies',
  {
    id: pk(),
    name: text('name').notNull(), // S0
    normalizedName: text('normalized_name'), // S0
    domain: text('domain'), // S0
    sizeBand: text('size_band'), // S0
    industry: text('industry'), // S0
    addedByUserId: uuid('added_by_user_id').references(() => users.id, { onDelete: 'set null' }), // S1
    ...timestamps(),
  },
  (t) => [index('companies_normalized_name_idx').on(t.normalizedName)],
);

/** company_boards (global, T-304). Retention: kept; retired flag. */
export const companyBoards = pgTable(
  'company_boards',
  {
    id: pk(),
    companyId: uuid('company_id').references(() => companies.id), // S0
    ats: text('ats').notNull(), // S0
    slug: text('slug').notNull(), // S0
    url: text('url'), // S0
    health: text('health'), // S0
    lastCheckedAt: timestamp('last_checked_at', TZ), // S0
    etag: text('etag'), // S0
    failureCount: integer('failure_count').default(0).notNull(), // S0
    retiredAt: timestamp('retired_at', TZ), // S0
    discoveredVia: text('discovered_via'), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('company_boards_ats_slug_key').on(t.ats, t.slug),
    index('company_boards_company_idx').on(t.companyId),
  ],
);

/** jobs (global, T-306). Retention: closed jobs kept 2 years for analytics. */
export const jobs = pgTable(
  'jobs',
  {
    id: pk(),
    sourceId: uuid('source_id').references(() => jobSources.id), // S0
    companyId: uuid('company_id').references(() => companies.id), // S0
    boardId: uuid('board_id').references(() => companyBoards.id), // S0
    externalId: text('external_id'), // S0
    canonicalUrl: text('canonical_url'), // S0 U
    title: text('title').notNull(), // S0 U
    titleId: uuid('title_id').references(() => titleCatalog.id), // S0
    seniority: text('seniority'), // S0
    location: text('location'), // S0 U
    remoteType: text('remote_type'), // S0
    compMin: integer('comp_min'), // S0
    compMax: integer('comp_max'), // S0
    compCurrency: text('comp_currency'), // S0
    descriptionText: text('description_text'), // S0 U
    postedAt: timestamp('posted_at', TZ), // S0
    firstSeenAt: timestamp('first_seen_at', TZ), // S0
    lastSeenAt: timestamp('last_seen_at', TZ), // S0
    closedAt: timestamp('closed_at', TZ), // S0
    contentHash: text('content_hash'), // S0
    version: integer('version'), // S0
    termsFlags: jsonb('terms_flags').notNull(), // S0
    ghostScore: doublePrecision('ghost_score'), // S0
    dedupeFingerprint: text('dedupe_fingerprint'), // S0
    formSchemaId: uuid('form_schema_id'), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('jobs_source_external_key').on(t.sourceId, t.externalId),
    index('jobs_company_idx').on(t.companyId),
    index('jobs_dedupe_idx').on(t.dedupeFingerprint),
    index('jobs_open_posted_idx')
      .on(t.postedAt)
      .where(sql`closed_at is null`),
    index('jobs_title_idx').on(t.titleId),
    check('jobs_terms_flags_ck', termsFlagsCheck(t.termsFlags)),
  ],
);

/** job_raw (global, T-301). Retention: 90 days. */
export const jobRaw = pgTable(
  'job_raw',
  {
    id: pk(),
    jobId: uuid('job_id').references(() => jobs.id), // S0
    payloadSha256: text('payload_sha256').notNull(), // S0
    objectKey: text('object_key').notNull(), // S0 PU
    fetchedAt: timestamp('fetched_at', TZ), // S0
    httpStatus: integer('http_status'), // S0
    etag: text('etag'), // S0
    ...timestamps(),
  },
  (t) => [index('job_raw_job_idx').on(t.jobId)],
);

/** job_requirements (global, T-306). Retention: with the job. */
export const jobRequirements = pgTable(
  'job_requirements',
  {
    id: pk(),
    jobId: uuid('job_id').references(() => jobs.id), // S0
    kind: text('kind').notNull(), // S0
    text: text('text'), // S0 U
    importance: doublePrecision('importance'), // S0
    route: text('route').notNull(), // S0
    promptVersion: text('prompt_version'), // S0
    ...timestamps(),
  },
  (t) => [index('job_requirements_job_idx').on(t.jobId)],
);

/** job_knockouts (global, T-306). Retention: with the job. */
export const jobKnockouts = pgTable(
  'job_knockouts',
  {
    id: pk(),
    jobId: uuid('job_id').references(() => jobs.id), // S0
    kind: text('kind').notNull(), // S0
    text: text('text'), // S0 U
    confidence: doublePrecision('confidence'), // S0
    ...timestamps(),
  },
  (t) => [
    index('job_knockouts_job_idx').on(t.jobId),
    check(
      'job_knockouts_kind_ck',
      sql`${t.kind} in ('citizenship', 'clearance', 'licence', 'on_site', 'other')`,
    ),
  ],
);

/** job_embeddings (global, T-308). Retention: with the job. */
export const jobEmbeddings = pgTable(
  'job_embeddings',
  {
    id: pk(),
    jobId: uuid('job_id').references(() => jobs.id), // S0
    model: text('model').notNull(), // S0
    vector: vector('vector', { dimensions: EMBEDDING_DIMENSIONS }), // S0
    contentHash: text('content_hash'), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('job_embeddings_job_model_key').on(t.jobId, t.model),
    index('job_embeddings_vector_idx').using('hnsw', t.vector.op('vector_cosine_ops')),
  ],
);

/** saved_links (user, T-408). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const savedLinks = pgTable(
  'saved_links',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    url: text('url'), // S1 UF
    title: text('title'), // S1 UF
    resolvedJobId: uuid('resolved_job_id').references(() => jobs.id), // S0
    resolutionStatus: text('resolution_status'), // S1
    ...timestamps(),
  },
  (t) => [index('saved_links_user_idx').on(t.userId)],
);
