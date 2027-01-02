/** Check constraints and queue indexes of the discovery tables, kept beside them (the schema file is at its size limit). */
import { sql } from 'drizzle-orm';
import { check, index, type AnyPgColumn, type ExtraConfigColumn } from 'drizzle-orm/pg-core';

/** Keys every terms_flags object must carry (T-301; full shape is TermsFlagsSchema in contracts). */
export const termsFlagsCheck = (col: AnyPgColumn) =>
  sql`jsonb_typeof(${col}) = 'object' and ${col} ?& array['v', 'source', 'access', 'automatedApply', 'attributionRequired', 'rawRetentionDays', 'reviewedAt']`;

const JS_SAFE_MAX = sql.raw('9007199254740991');
/** T-822: a pay figure is a whole number a JavaScript reader holds exactly. */
export const payRangeCheck = (t: { payMin: AnyPgColumn; payMax: AnyPgColumn }) =>
  check(
    'jobs_pay_range_ck',
    sql`(${t.payMin} is null or ${t.payMin} between 0 and ${JS_SAFE_MAX}) and (${t.payMax} is null or ${t.payMax} between 0 and ${JS_SAFE_MAX})`,
  );

/** T-830: one of five types, read from the posting or its title, and a source whenever there is a type. */
export const employmentTypeChecks = (t: {
  employmentType: AnyPgColumn;
  employmentTypeSource: AnyPgColumn;
}) => [
  check(
    'jobs_employment_type_ck',
    sql`${t.employmentType} in ('full_time', 'part_time', 'contract', 'internship', 'temporary')`,
  ),
  check('jobs_employment_type_source_ck', sql`${t.employmentTypeSource} in ('ats', 'title')`),
  check(
    'jobs_employment_type_pair_ck',
    sql`(${t.employmentType} is null) = (${t.employmentTypeSource} is null)`,
  ),
];

/** T-854: one of four kinds, and the too-much flag only beside a kind. */
export const earlyCareerChecks = (t: {
  earlyCareerKind: AnyPgColumn;
  earlyCareerAskedTooMuch: AnyPgColumn;
}) => [
  check(
    'jobs_early_career_kind_ck',
    sql`${t.earlyCareerKind} in ('internship', 'co_op', 'graduate_program', 'entry_level')`,
  ),
  check(
    'jobs_early_career_pair_ck',
    sql`(${t.earlyCareerKind} is null) = (${t.earlyCareerAskedTooMuch} is null)`,
  ),
];

/** T-830: the original figures come as a pair, the low one not above the high one. */
export const payOrigCheck = (t: { payOrigMin: AnyPgColumn; payOrigMax: AnyPgColumn }) =>
  check(
    'jobs_pay_orig_ck',
    sql`(${t.payOrigMin} is null) = (${t.payOrigMax} is null) and (${t.payOrigMin} is null or (${t.payOrigMin} >= 0 and ${t.payOrigMin} <= ${t.payOrigMax}))`,
  );

export const sourceTierCheck = (tier: AnyPgColumn) =>
  check(
    'jobs_source_tier_ck',
    sql`${tier} is null or ${tier} in ('employer_posted', 'employer_claimed', 'company_site', 'job_board')`,
  );

const RULES_NOT_RUN = sql.raw(
  "enrich_status = 'pending' AND content_hash IS NOT NULL AND enriched_hash IS DISTINCT FROM content_hash",
);
/** T-824: the queues of the rules step and of the dedupe pass (processing-stages.ts). */
export const processingQueueIndexes = (
  t: Record<'id' | 'lastSeenAt' | 'firstSeenAt' | 'closedAt', ExtraConfigColumn>,
) => [
  index('jobs_rules_waiting_idx')
    .on(t.lastSeenAt.desc().nullsLast(), t.id)
    .where(sql`${RULES_NOT_RUN}`),
  index('jobs_roles_waiting_idx')
    .on(t.firstSeenAt, t.id)
    .where(
      sql`dedupe_fingerprint IS NULL AND normalized_title IS NOT NULL AND description_text IS NOT NULL AND NOT (${RULES_NOT_RUN})`,
    ),
  // T-827: closed jobs that still have their text (job-archive.ts).
  index('jobs_archive_due_idx')
    .on(t.closedAt, t.id)
    .where(sql`closed_at IS NOT NULL AND content_hash IS NOT NULL`),
];

/** The ranges of a board's reason, confirmation, cadence and lane columns (T-967 moved them here to keep discovery.ts under its limit). */
export const boardChecks = (t: {
  retiredReason: AnyPgColumn;
  retiredBy: AnyPgColumn;
  confirmedVia: AnyPgColumn;
  refreshIntervalS: AnyPgColumn;
  crawlLane: AnyPgColumn;
}) => [
  check(
    'company_boards_retired_reason_ck',
    sql`${t.retiredReason} IS NULL OR ${t.retiredReason} IN ('gone', 'errors', 'unclaimed')`,
  ),
  check(
    'company_boards_retired_by_ck',
    sql`${t.retiredBy} IS NULL OR ${t.retiredBy} IN ('health', 'feed_off', 'operator')`,
  ),
  check(
    'company_boards_confirmed_via_ck',
    sql`${t.confirmedVia} IS NULL OR ${t.confirmedVia} IN ('import', 'domain_link', 'staff')`,
  ),
  check('company_boards_refresh_interval_range', sql`${t.refreshIntervalS} BETWEEN 3600 AND 86400`),
  check(
    'company_boards_crawl_lane_known',
    sql`${t.crawlLane} IN ('ats_feed', 'company_site', 'job_board', 'source_finding')`,
  ),
];
