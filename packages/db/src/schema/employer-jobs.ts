/**
 * Employer jobs and their in-app application forms (T-968), migration 0113. Employer side: scoped
 * by organisation with RLS, like employer.ts. Versions are append-only (D8). Self-ID answers and
 * their counts are on the shared side: no role holds a grant on them, and the employer reads only
 * the suppressed counts through employer_self_id_counts (D7). Classes are in the T-005 register.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
import { employerOrgs, employerUsers } from './employer.js';

/** Hours and months in a year, for the annual pay figures (T-961's factors, D6). */
const ANNUAL = sql`CASE "pay_period" WHEN 'hour' THEN 2080 WHEN 'month' THEN 12 WHEN 'year' THEN 1 END`;

/** employer_jobs (employer, T-968). A job an organisation writes; listed by the listing worker (D9, D11). */
export const employerJobs = pgTable(
  'employer_jobs',
  {
    id: pk(), // S1
    orgId: uuid('org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    title: text('title').notNull(), // S1 U
    description: text('description').notNull().default(''), // S1 U
    placeIds: uuid('place_ids')
      .array()
      .notNull()
      .default(sql`'{}'`), // S0
    remotePolicy: text('remote_policy').notNull().default('onsite'), // S0
    remoteCountries: text('remote_countries')
      .array()
      .notNull()
      .default(sql`'{}'`), // S0
    payMin: numeric('pay_min', { precision: 12, scale: 2 }), // S0
    payMax: numeric('pay_max', { precision: 12, scale: 2 }), // S0
    payCurrency: text('pay_currency'), // S0
    payPeriod: text('pay_period'), // S0
    payMinAnnual: numeric('pay_min_annual', { precision: 14, scale: 2 }).generatedAlwaysAs(
      sql`"pay_min" * ${ANNUAL}`,
    ), // S0
    payMaxAnnual: numeric('pay_max_annual', { precision: 14, scale: 2 }).generatedAlwaysAs(
      sql`"pay_max" * ${ANNUAL}`,
    ), // S0
    closingAt: timestamp('closing_at', TZ), // S0
    status: text('status').notNull().default('draft'), // S1
    holdCodes: text('hold_codes')
      .array()
      .notNull()
      .default(sql`'{}'`), // S1
    liveFormVersionId: uuid('live_form_version_id'), // S1
    jobId: uuid('job_id'), // S0, the listed jobs row; no foreign key across the T-965 wall
    revision: integer('revision').notNull().default(1), // S0
    checkedRegisterVersion: integer('checked_register_version'), // S0
    checkedAt: timestamp('checked_at', TZ), // S0
    closedAt: timestamp('closed_at', TZ), // S0
    /** The hold a job had when it was closed; reopening puts it back (T-968 part 3). */
    closedHoldCodes: text('closed_hold_codes')
      .array()
      .notNull()
      .default(sql`'{}'`), // S1
    /** When the listing worker last took the job up (part 4). */
    checkTriedAt: timestamp('check_tried_at', TZ), // S0
    /** What the checks matched: `{ code, rule?, field? }`, never the employer's words. */
    holdFindings: jsonb('hold_findings')
      .notNull()
      .default(sql`'[]'::jsonb`), // S1
    /** The hold codes staff cleared, for this revision only. */
    clearedCodes: text('cleared_codes')
      .array()
      .notNull()
      .default(sql`'{}'`), // S1
    clearedRevision: integer('cleared_revision'), // S0
    createdBy: uuid('created_by')
      .notNull()
      .references(() => employerUsers.id), // S1
    ...timestamps(),
  },
  (t): PgTableExtraConfigValue[] => [
    index('employer_jobs_closing_idx')
      .on(t.closingAt)
      .where(sql`${t.closingAt} IS NOT NULL AND ${t.status} IN ('checking', 'listed')`),
    unique('employer_jobs_id_org_key').on(t.id, t.orgId),
    check(
      'employer_jobs_pay_listed_ck',
      sql`${t.status} NOT IN ('checking', 'listed') OR ${t.payMin} IS NOT NULL`,
    ),
    check(
      'employer_jobs_status_ck',
      sql`${t.status} IN ('draft', 'checking', 'listed', 'held', 'closed')`,
    ),
    foreignKey({
      name: 'employer_jobs_live_version_fk',
      columns: [t.liveFormVersionId, t.id],
      foreignColumns: [employerFormVersions.id, employerFormVersions.jobId],
    }),
    index('employer_jobs_org_idx').on(t.orgId, t.createdAt),
    index('employer_jobs_created_by_idx').on(t.createdBy),
    index('employer_jobs_live_version_idx').on(t.liveFormVersionId, t.id),
    index('employer_jobs_status_idx')
      .on(t.status)
      .where(sql`status IN ('checking', 'listed')`),
  ],
);

/** employer_form_drafts (employer, T-968). The form being edited; publishing compiles it into a version. */
export const employerFormDrafts = pgTable(
  'employer_form_drafts',
  {
    jobId: uuid('job_id').primaryKey(), // S1
    orgId: uuid('org_id').notNull(), // S1
    draft: jsonb('draft').notNull(), // S1 U
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => employerUsers.id), // S1
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'employer_form_drafts_job_fk',
      columns: [t.jobId, t.orgId],
      foreignColumns: [employerJobs.id, employerJobs.orgId],
    }).onDelete('cascade'),
    index('employer_form_drafts_job_org_idx').on(t.jobId, t.orgId),
    index('employer_form_drafts_updated_by_idx').on(t.updatedBy),
  ],
);

/** employer_form_versions (employer, T-968). Append-only compiled forms (D8); written only by employer_publish_job. */
export const employerFormVersions = pgTable(
  'employer_form_versions',
  {
    id: pk(), // S1
    jobId: uuid('job_id').notNull(), // S1
    orgId: uuid('org_id').notNull(), // S1
    n: integer('n').notNull(), // S0
    schema: jsonb('schema').notNull(), // S1 U, the compiled FormSchema
    selfIdBlock: text('self_id_block'), // S0
    contentHash: text('content_hash').notNull(), // S0
    certifies: boolean('certifies').notNull(), // S0
    createdBy: uuid('created_by')
      .notNull()
      .references(() => employerUsers.id), // S1
    createdAt: timestamp('created_at', TZ).notNull().defaultNow(), // S1
  },
  (t): PgTableExtraConfigValue[] => [
    unique('employer_form_versions_job_n_key').on(t.jobId, t.n),
    unique('employer_form_versions_id_job_key').on(t.id, t.jobId),
    foreignKey({
      name: 'employer_form_versions_job_fk',
      columns: [t.jobId, t.orgId],
      foreignColumns: [employerJobs.id, employerJobs.orgId],
    }),
    index('employer_form_versions_job_org_idx').on(t.jobId, t.orgId),
    index('employer_form_versions_created_by_idx').on(t.createdBy),
    index('employer_form_versions_org_created_idx').on(t.orgId, t.createdAt),
  ],
);

/**
 * employer_self_id_tallies (shared, T-968 D7). One counter per job, block version, question and
 * answer code: no row is about a person. No grant to any role; read only through the suppressed
 * snapshot in employer_self_id_counts.
 */
export const employerSelfIdTallies = pgTable(
  'employer_self_id_tallies',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => employerJobs.id, { onDelete: 'cascade' }), // S1
    blockVersion: text('block_version').notNull(), // S0
    question: text('question').notNull(), // S0
    answerCode: text('answer_code').notNull(), // S1
    answers: integer('answers').notNull(), // S1
  },
  (t) => [
    primaryKey({
      name: 'employer_self_id_tallies_pk',
      columns: [t.jobId, t.blockVersion, t.question, t.answerCode],
    }),
  ],
);

/** employer_self_id_snapshots (shared, T-968 D7). The suppressed cells published at most weekly. */
export const employerSelfIdSnapshots = pgTable(
  'employer_self_id_snapshots',
  {
    id: pk(), // S0
    jobId: uuid('job_id').notNull(), // S1
    orgId: uuid('org_id').notNull(), // S1
    answersCounted: integer('answers_counted').notNull(), // S1
    cells: jsonb('cells').notNull(), // S1, only cells left after suppression
    takenAt: timestamp('taken_at', TZ).notNull().defaultNow(), // S1
  },
  (t) => [
    foreignKey({
      name: 'employer_self_id_snapshots_job_fk',
      columns: [t.jobId, t.orgId],
      foreignColumns: [employerJobs.id, employerJobs.orgId],
    }).onDelete('cascade'),
    index('employer_self_id_snapshots_job_org_idx').on(t.jobId, t.orgId, t.takenAt),
  ],
);
