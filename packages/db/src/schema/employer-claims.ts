/**
 * Employers claim the jobs we crawled (T-967 part 1, docs/design/T-967.md section 3). Employer side,
 * scoped by organisation with RLS like employer.ts. Claims, permissions and the tier they write are
 * changed only through definers; the employer role holds no grant on `jobs`, `companies` or
 * `company_boards`.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
import { employerOrgs, employerUsers } from './employer.js';

export const DELIVERY_CHOICES = ['in_app', 'email', 'hiring_system'] as const;

/** employer_permissions (employer, T-967 D5). The exact consent text, person and time; kept after withdrawal as proof. */
export const employerPermissions = pgTable(
  'employer_permissions',
  {
    id: pk(), // S1
    orgId: uuid('org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    companyId: uuid('company_id').notNull(), // S0, no foreign key across the T-965 wall
    grantedBy: uuid('granted_by')
      .notNull()
      .references(() => employerUsers.id), // S1
    textVersion: text('text_version').notNull(), // S0
    consentText: text('consent_text').notNull(), // S0, public copy shown at the tap
    showsDescription: boolean('shows_description').notNull().default(false), // S0
    previousIntervalS: integer('previous_interval_s'), // S0, the board cadence before the claim (D8)
    grantedAt: timestamp('granted_at', TZ).notNull().defaultNow(), // S1
    withdrawnAt: timestamp('withdrawn_at', TZ), // S1
    withdrawnBy: uuid('withdrawn_by'), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('employer_permissions_active_key')
      .on(t.orgId, t.companyId)
      .where(sql`withdrawn_at IS NULL`),
    index('employer_permissions_org_idx').on(t.orgId, t.grantedAt),
    index('employer_permissions_granted_by_idx').on(t.grantedBy),
  ],
);

/** employer_claimed_jobs (employer, T-967 D6). One active claim per job (D1, W3 on #963). */
export const employerClaimedJobs = pgTable(
  'employer_claimed_jobs',
  {
    id: pk(), // S1
    orgId: uuid('org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    jobId: uuid('job_id').notNull(), // S0, the crawled jobs row; no foreign key across the wall
    permissionId: uuid('permission_id')
      .notNull()
      .references(() => employerPermissions.id), // S1
    claimedAt: timestamp('claimed_at', TZ).notNull().defaultNow(), // S1
    releasedAt: timestamp('released_at', TZ), // S1
    releaseReason: text('release_reason'), // S1, a code
    deliveryChoice: text('delivery_choice'), // S1, null until answered (D10)
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('employer_claimed_jobs_active_key')
      .on(t.jobId)
      .where(sql`released_at IS NULL`),
    index('employer_claimed_jobs_org_idx').on(t.orgId, t.claimedAt),
    index('employer_claimed_jobs_permission_idx').on(t.permissionId),
    check(
      'employer_claimed_jobs_choice_ck',
      sql`${t.deliveryChoice} IS NULL OR ${t.deliveryChoice} IN ('in_app', 'email', 'hiring_system')`,
    ),
    check(
      'employer_claimed_jobs_reason_ck',
      sql`${t.releaseReason} IS NULL OR ${t.releaseReason} ~ '^[a-z_]{1,40}$'`,
    ),
  ],
);

/** employer_link_requests (employer, T-967 D2). A pasted link, read later by the worker; may name a competitor's board. */
export const employerLinkRequests = pgTable(
  'employer_link_requests',
  {
    id: pk(), // S1
    orgId: uuid('org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    createdBy: uuid('created_by')
      .notNull()
      .references(() => employerUsers.id), // S1
    url: text('url').notNull(), // S1, never logged
    status: text('status').notNull().default('pending'), // S1
    code: text('code'), // S1
    boardId: uuid('board_id'), // S0, no foreign key across the wall
    jobCount: integer('job_count'), // S0
    terminalAt: timestamp('terminal_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('employer_link_requests_org_idx').on(t.orgId, t.createdAt),
    index('employer_link_requests_created_by_idx').on(t.createdBy),
    index('employer_link_requests_open_idx')
      .on(t.createdAt)
      .where(sql`status IN ('pending', 'reading', 'listing')`),
    check(
      'employer_link_requests_status_ck',
      sql`${t.status} IN ('pending', 'reading', 'listing', 'listed', 'refused', 'failed')`,
    ),
    check('employer_link_requests_url_ck', sql`length(${t.url}) <= 2048`),
  ],
);
