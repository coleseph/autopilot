/** Domain: discovery (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  smallint,
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  halfvec,
  vector,
} from 'drizzle-orm/pg-core';
import { EMBEDDING_DIMENSIONS, TZ, pk, timestamps } from './columns.js';
import { titleCatalog } from './catalog.js';
import { geoPlaces } from './places.js';
import {
  employmentTypeChecks,
  payOrigCheck,
  payRangeCheck,
  processingQueueIndexes,
  sourceTierCheck,
  termsFlagsCheck,
} from './discovery-checks.js';
import { users } from './identity.js';
import { llmBatches } from './platform.js';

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
  (t) => [
    index('companies_added_by_user_id_idx').on(t.addedByUserId),
    index('companies_normalized_name_idx').on(t.normalizedName),
  ],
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
    listingHeldAt: timestamp('listing_held_at', TZ), // S0
    /** T-826: the last complete listing. Every open job it did not miss was seen then (last-seen.ts). */
    listedAt: timestamp('listed_at', TZ), // S0
    discoveredVia: text('discovered_via'), // S0
    // T-714 §3, §4: adaptive cadence, conditional requests, detail sweep.
    refreshIntervalS: integer('refresh_interval_s').default(3600).notNull(), // S0
    dueAt: timestamp('due_at', TZ), // S0
    /** T-967 D8: the cadence before the first live claim on the board; NULL while it is not pinned. */
    claimPreviousIntervalS: integer('claim_previous_interval_s'), // S0
    listingHash: text('listing_hash'), // S0
    lastChangedAt: timestamp('last_changed_at', TZ), // S0
    lastModified: text('last_modified'), // S0
    detailRefreshedAt: timestamp('detail_refreshed_at', TZ), // S0
    detailSweepSeq: integer('detail_sweep_seq').default(0).notNull(), // S0
    // T-950 §D1, D3, D4: the lane and host a board is crawled from (set by a trigger from `ats`,
    // `slug` and `url`), and the numbered lease a worker holds while it refreshes the board.
    crawlLane: text('crawl_lane'), // S0
    hostKey: text('host_key'), // S0
    leaseSeq: bigint('lease_seq', { mode: 'number' }).default(0).notNull(), // S0
    leasedBy: text('leased_by'), // S0
    leaseUntil: timestamp('lease_until', TZ), // S0
    // T-950 §D5: a bot check or a robots.txt refusal pauses the board until reviewed.
    pausedUntil: timestamp('paused_until', TZ), // S0
    pausedReason: text('paused_reason'), // S0
    pauseCount: integer('pause_count').default(0).notNull(), // S0
    // T-894 D2: how a board came to count as its company's own; null means not confirmed.
    confirmedVia: text('confirmed_via'), // S0
    confirmCheckedAt: timestamp('confirm_checked_at', TZ), // S0
    confirmBlockedAt: timestamp('confirm_blocked_at', TZ), // S0
    // T-894 part 4: a staff decision whose jobs a worker has not moved yet.
    confirmPendingAt: timestamp('confirm_pending_at', TZ), // S0
    confirmCompanyId: uuid('confirm_company_id'), // S0: the company a staff confirm names, until applied
    // T-829: reads in a row that found the board gone (404, 410), and when the first did.
    goneCount: integer('gone_count').default(0).notNull(), // S0
    goneFirstAt: timestamp('gone_first_at', TZ), // S0
    retiredReason: text('retired_reason'), // S0
    readOkAt: timestamp('read_ok_at', TZ), // S0: a listing was last read well (T-828)
    failReason: text('fail_reason'), // S0: why the last check failed, a CRAWL_FAIL_REASONS code
    failingSince: timestamp('failing_since', TZ), // S0
    listedCount: integer('listed_count'), // S0: postings the last full listing named (T-828)
    elsewhereCount: integer('elsewhere_count'), // S0
    listingComplete: boolean('listing_complete'), // S0
    moveCheckedAt: timestamp('move_checked_at', TZ), // S0
    // T-971 D1: the one key of the source, set by a trigger from `ats`, `slug` and `url`.
    sourceKey: text('source_key'), // S0
    ...timestamps(),
  },
  (t) => [
    check(
      'company_boards_retired_reason_ck',
      sql`${t.retiredReason} IS NULL OR ${t.retiredReason} IN ('gone', 'errors', 'unclaimed')`,
    ),
    check(
      'company_boards_confirmed_via_ck',
      sql`${t.confirmedVia} IS NULL OR ${t.confirmedVia} IN ('import', 'domain_link', 'staff')`,
    ),
    check(
      'company_boards_refresh_interval_range',
      sql`${t.refreshIntervalS} BETWEEN 3600 AND 86400`,
    ),
    check(
      'company_boards_crawl_lane_known',
      sql`${t.crawlLane} IN ('ats_feed', 'company_site', 'job_board', 'source_finding')`,
    ),
    index('company_boards_lane_due_idx')
      .on(t.crawlLane, sql`(coalesce(${t.dueAt}, ${t.lastCheckedAt}))`, t.id)
      .where(sql`${t.retiredAt} IS NULL`),
    index('company_boards_host_key_idx').on(t.hostKey),
    index('company_boards_confirm_pending_idx')
      .on(t.confirmPendingAt)
      .where(sql`${t.confirmPendingAt} IS NOT NULL`),
    check(
      'company_boards_paused_reason_known',
      sql`${t.pausedReason} IS NULL OR ${t.pausedReason} IN ('robots_disallowed', 'bot_check', 'terms_withdrawn')`,
    ),
    check(
      'company_boards_pause_shape',
      sql`(${t.pausedUntil} IS NULL) = (${t.pausedReason} IS NULL)`,
    ),
    index('company_boards_paused_idx')
      .on(t.pausedUntil)
      .where(sql`${t.pausedUntil} IS NOT NULL`),
    uniqueIndex('company_boards_ats_slug_key').on(t.ats, t.slug),
    uniqueIndex('company_boards_source_key_key').on(t.sourceKey),
    index('company_boards_company_idx').on(t.companyId),
  ],
);

/** jobs (global, T-306). Retention: closed jobs kept 2 years for analytics, their text for 30 days (T-827). */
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
    // T-822 (F-48): the pay range in whole currency units, wide enough for any currency. The two
    // 32-bit columns above stay until the release that reads these is live everywhere (contract).
    payMin: bigint('pay_min', { mode: 'number' }), // S0
    payMax: bigint('pay_max', { mode: 'number' }), // S0
    compCurrency: text('comp_currency'), // S0
    descriptionText: text('description_text'), // S0 U
    postedAt: timestamp('posted_at', TZ), // S0
    firstSeenAt: timestamp('first_seen_at', TZ), // S0
    lastSeenAt: timestamp('last_seen_at', TZ), // S0
    closedAt: timestamp('closed_at', TZ), // S0
    closedReason: text('closed_reason'), // S0
    missingCount: smallint('missing_count').default(0).notNull(), // S0
    firstMissingAt: timestamp('first_missing_at', TZ), // S0
    contentHash: text('content_hash'), // S0
    version: integer('version'), // S0
    termsFlags: jsonb('terms_flags').notNull(), // S0
    ghostScore: doublePrecision('ghost_score'), // S0
    dedupeFingerprint: text('dedupe_fingerprint'), // S0
    formSchemaId: uuid('form_schema_id'), // S0
    normalizedTitle: text('normalized_title'), // S0 U
    titleMatchScore: real('title_match_score'), // S0
    senioritySource: text('seniority_source'), // S0
    compPeriod: text('comp_period'), // S0
    compSource: text('comp_source'), // S0
    // T-830: the pay as the posting wrote it (per hour or per month), beside the yearly `comp_*` /
    // `pay_*` figures computed from it; null for a yearly figure. `comp_period` says which.
    payOrigMin: numeric('pay_orig_min', { precision: 14, scale: 2 }), // S0
    payOrigMax: numeric('pay_orig_max', { precision: 14, scale: 2 }), // S0
    descriptionHash: text('description_hash'), // S0
    enrichStatus: text('enrich_status').default('pending').notNull(), // S0
    /** T-713: 'none' | 'basic' (deterministic pass only) | 'full' (plus model requirements and knockouts). */
    enrichLevel: text('enrich_level').default('none').notNull(), // S0
    enrichAttempts: integer('enrich_attempts').default(0).notNull(), // S0
    enrichedHash: text('enriched_hash'), // S0
    enrichedAt: timestamp('enriched_at', TZ), // S0
    enrichClaimedAt: timestamp('enrich_claimed_at', TZ), // S0
    embedClaimedAt: timestamp('embed_claimed_at', TZ), // S0; T-824, the embedding step's lease
    /** T-713 part 3: the batch this job's enrichment is in flight in; cleared on collect or expiry. */
    enrichBatchId: uuid('enrich_batch_id').references(() => llmBatches.id, {
      onDelete: 'set null',
    }), // S0
    /** T-307: the canonical posting this one repeats (same block, near-identical text); null for originals. */
    duplicateOf: uuid('duplicate_of').references((): AnyPgColumn => jobs.id, {
      onDelete: 'set null',
    }), // S0
    repostCount: integer('repost_count').default(0).notNull(), // S0
    ghostReasons: text('ghost_reasons').array(), // S0
    /** T-714 §4: hash of the list entry the stored detail was built from. */
    listingHash: text('listing_hash'), // S0
    /** CO-16 part 2: the content hash the scam score was last computed for. */
    scamScoredHash: text('scam_scored_hash'), // S0
    /** T-961 D1: the role (copy group) this posting belongs to; every copy carries its root's. */
    roleId: uuid('role_id'), // S0 (FK to job_roles in migration 0109; not declared here, which would make the schema files a cycle)
    /** T-961 D3: where the posting came from. Derived by the workers, never typed in. */
    sourceTier: text('source_tier'), // S0
    contentChangedAt: timestamp('content_changed_at', TZ), // S0; T-961 D4, a touch keeps it
    /** T-830: full_time, part_time, contract, internship or temporary; null when the posting states none. */
    employmentType: text('employment_type'), // S0
    /** T-830: 'ats' when the hiring system stated it, 'title' when the rules read it from the title. */
    employmentTypeSource: text('employment_type_source'), // S0
    ...timestamps(),
  },
  (t) => [
    index('jobs_content_changed_idx')
      .on(t.contentChangedAt)
      .where(sql`role_id is not null`),
    index('jobs_role_id_idx').on(t.roleId),
    sourceTierCheck(t.sourceTier),

    uniqueIndex('jobs_source_external_key').on(t.sourceId, t.externalId),
    index('jobs_enrich_pending_idx')
      .on(t.enrichStatus, t.lastSeenAt)
      .where(sql`enrich_status = 'pending'`),
    ...processingQueueIndexes(t),
    check(
      'jobs_enrich_status_ck',
      sql`${t.enrichStatus} in ('pending', 'done', 'failed', 'skipped')`,
    ),
    check('jobs_enrich_level_ck', sql`${t.enrichLevel} in ('none', 'basic', 'full')`),
    check('jobs_seniority_source_ck', sql`${t.senioritySource} in ('title', 'model', 'none')`),
    payRangeCheck(t),
    payOrigCheck(t),
    check('jobs_comp_period_ck', sql`${t.compPeriod} in ('year', 'month', 'hour')`),
    check('jobs_comp_source_ck', sql`${t.compSource} in ('ats', 'text')`),
    ...employmentTypeChecks(t),
    index('jobs_enrich_batch_idx')
      .on(t.enrichBatchId)
      .where(sql`enrich_batch_id is not null`),
    index('jobs_scam_pending_idx')
      .on(t.firstSeenAt)
      .where(
        sql`closed_at IS NULL AND content_hash IS NOT NULL AND scam_scored_hash IS DISTINCT FROM content_hash`,
      ),
    index('jobs_company_idx').on(t.companyId),
    index('jobs_board_idx').on(t.boardId),
    index('jobs_fingerprint_block_idx').on(sql`left(${t.dedupeFingerprint}, 16)`),
    index('jobs_duplicate_of_idx')
      .on(t.duplicateOf)
      .where(sql`${t.duplicateOf} is not null`),
    check(
      'jobs_duplicate_not_self_ck',
      sql`${t.duplicateOf} is null or ${t.duplicateOf} <> ${t.id}`,
    ),
    check(
      'jobs_ghost_score_ck',
      sql`${t.ghostScore} is null or (${t.ghostScore} >= 0 and ${t.ghostScore} <= 1)`,
    ),
    index('jobs_open_posted_idx')
      .on(t.postedAt)
      .where(sql`closed_at is null`),
    index('jobs_title_idx').on(t.titleId),
    index('jobs_title_recall_full_idx')
      .on(t.titleId, t.lastSeenAt.desc().nullsLast(), t.id)
      .where(sql`closed_at is null and enrich_level = 'full'`),
    // T-705: the match fan-out's "new job since the last run" probe per title.
    index('jobs_title_enriched_idx')
      .on(t.titleId, t.enrichedAt)
      .where(sql`closed_at is null and enrich_status = 'done'`),
    check('jobs_terms_flags_ck', termsFlagsCheck(t.termsFlags)),
  ],
);

/** job_locations (global, T-306). Retention: with the job. */
export const jobLocations = pgTable(
  'job_locations',
  {
    id: pk(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }), // S0
    raw: text('raw'), // S0 U
    city: text('city'), // S0
    region: text('region'), // S0
    country: text('country'), // S0
    geoPlaceId: uuid('geo_place_id').references(() => geoPlaces.id), // S0
    lat: doublePrecision('lat'), // S0
    lon: doublePrecision('lon'), // S0
    kind: text('kind').notNull(), // S0
    ...timestamps(),
  },
  (t) => [
    index('job_locations_job_idx').on(t.jobId),
    index('job_locations_country_region_idx').on(t.country, t.region),
    index('job_locations_geo_place_idx').on(t.geoPlaceId),
    // T-831: the jobs of a person's state, city or radius, for the exact search over a small area.
    index('job_locations_region_city_idx').on(t.region, t.city),
    index('job_locations_lat_lon_idx')
      .on(t.lat, t.lon)
      .where(sql`${t.lat} is not null`),
    check('job_locations_kind_ck', sql`${t.kind} in ('onsite', 'hybrid', 'remote')`),
  ],
);

/** job_enrichments (global, T-306): shared cache keyed by content hash. Retention: 90 days unreferenced (T-827). */
export const jobEnrichments = pgTable(
  'job_enrichments',
  {
    id: pk(),
    contentHash: text('content_hash').notNull(), // S0
    enrichmentVersion: integer('enrichment_version').notNull(), // S0
    requirements: jsonb('requirements').notNull(), // S0 U
    knockouts: jsonb('knockouts').notNull(), // S0 U
    modelSeniority: text('model_seniority'), // S0
    promptVersions: jsonb('prompt_versions').notNull(), // S0
    costUsdMicros: bigint('cost_usd_micros', { mode: 'number' }).default(0).notNull(), // S0
    ...timestamps(),
  },
  (t) => [uniqueIndex('job_enrichments_key').on(t.contentHash, t.enrichmentVersion)],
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
    required: boolean('required').default(true).notNull(), // S0
    years: integer('years'), // S0
    contentHash: text('content_hash'), // S0
    ...timestamps(),
  },
  (t) => [
    index('job_requirements_job_idx').on(t.jobId),
    check(
      'job_requirements_kind_ck',
      sql`${t.kind} in ('skill', 'experience', 'education', 'certification', 'language', 'authorization', 'other')`,
    ),
  ],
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
    quoteStart: integer('quote_start'), // S0
    quoteEnd: integer('quote_end'), // S0
    detail: text('detail'), // S0 U
    contentHash: text('content_hash'), // S0
    ...timestamps(),
  },
  (t) => [
    index('job_knockouts_job_idx').on(t.jobId),
    check(
      'job_knockouts_kind_ck',
      sql`${t.kind} in ('citizenship', 'clearance', 'licence', 'on_site', 'no_sponsorship', 'other')`,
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
    // T-886: the same vector at half precision, kept in the row itself (STORAGE PLAIN, set in the
    // migration). The exact search over one area's jobs reads it; the full vector lives out of line
    // and costs several page reads a job. The database fills it, no writer sets it.
    half: halfvec('half', { dimensions: EMBEDDING_DIMENSIONS }).generatedAlwaysAs(
      sql`("vector")::halfvec(1024)`,
    ), // S0
    contentHash: text('content_hash'), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('job_embeddings_job_model_key').on(t.jobId, t.model),
    // T-831: built with ef_construction 200; the default 64 keeps recall at 200 under 0.95.
    index('job_embeddings_vector_ef200_idx')
      .using('hnsw', t.vector.op('vector_cosine_ops'))
      .with({ m: 16, ef_construction: 200 }),
  ],
);
