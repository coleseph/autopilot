/**
 * Employer accounts (T-965, ADR-0035), migrations 0102 and 0103. Kept apart from candidate data: no table here
 * has a user_id or any key to a candidate table, and only the employer role holds a grant on them
 * (scoped by organisation with RLS; see table-owners.ts). Classes are in the T-005 register.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';

/** SHA-256 of an invitation token (32 bytes). Not a keyed hash: the token is 32 random bytes. */
const tokenHash = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
  fromDriver: (value) => new Uint8Array(value),
});

/** employer_users (employer, T-965). One row per employer person, keyed by the employer WorkOS client's subject. */
export const employerUsers = pgTable(
  'employer_users',
  {
    id: pk(), // S1
    providerSub: text('provider_sub').notNull().unique(), // S2
    email: text('email').notNull(), // S2, verified, case-folded
    displayName: text('display_name'), // S2
    status: text('status').notNull().default('active'), // S1
    ...timestamps(),
  },
  (t) => [check('employer_users_status_ck', sql`${t.status} IN ('active', 'disabled')`)],
);

/** employer_orgs (employer, T-965). An employer organisation; shared reads need `verified` (D12). */
export const employerOrgs = pgTable(
  'employer_orgs',
  {
    id: pk(), // S1
    name: text('name').notNull(), // S1
    verificationStatus: text('verification_status').notNull().default('unverified'), // S1
    kind: text('kind').notNull().default('employer'), // S1: employer | school | student_org (T-837)
    createdBy: uuid('created_by')
      .notNull()
      .references(() => employerUsers.id), // S1
    /** T-969 D9: a staff test organisation, set by app_set_org_test only. */
    isTest: boolean('is_test').notNull().default(false), // S1
    /** The employer terms version an owner accepted; null counts as none (T-969 condition 15). */
    termsVersion: integer('terms_version'), // S1
    termsAcceptedAt: timestamp('terms_accepted_at', TZ), // S1
    termsAcceptedBy: uuid('terms_accepted_by'), // S1
    ...timestamps(),
  },
  (t) => [
    index('employer_orgs_created_by_idx').on(t.createdBy),
    check('employer_orgs_kind_ck', sql`${t.kind} IN ('employer', 'school', 'student_org')`),
  ],
);

/** employer_memberships (employer, T-965). Who belongs to which organisation, with which role (D7). */
export const employerMemberships = pgTable(
  'employer_memberships',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    employerUserId: uuid('employer_user_id')
      .notNull()
      .references(() => employerUsers.id, { onDelete: 'cascade' }), // S1
    role: text('role').notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    primaryKey({ name: 'employer_memberships_pk', columns: [t.orgId, t.employerUserId] }),
    index('employer_memberships_user_idx').on(t.employerUserId),
  ],
);

/** employer_invitations (employer, T-965). Hashed, single-use, email-bound, 7-day invitations (D8). */
export const employerInvitations = pgTable(
  'employer_invitations',
  {
    id: pk(), // S1
    orgId: uuid('org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    email: text('email').notNull(), // S2
    role: text('role').notNull(), // S1
    tokenHash: tokenHash('token_hash').notNull().unique(), // S2
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    acceptedAt: timestamp('accepted_at', TZ), // S1
    acceptedBy: uuid('accepted_by').references(() => employerUsers.id), // S1
    revokedAt: timestamp('revoked_at', TZ), // S1
    invitedBy: uuid('invited_by')
      .notNull()
      .references(() => employerUsers.id), // S1
    ...timestamps(),
  },
  (t) => [
    index('employer_invitations_org_idx').on(t.orgId),
    index('employer_invitations_invited_by_idx').on(t.invitedBy),
    index('employer_invitations_accepted_by_idx').on(t.acceptedBy),
    uniqueIndex('employer_invitations_pending_key')
      .on(t.orgId, t.email)
      .where(sql`accepted_at IS NULL AND revoked_at IS NULL`),
  ],
);

/** employer_audit_events (employer, T-965). Append-only; written only by the employer definer functions (D10). */
export const employerAuditEvents = pgTable(
  'employer_audit_events',
  {
    id: pk(), // S1
    orgId: uuid('org_id'), // S1, no foreign key: the audit outlives the organisation
    employerUserId: uuid('employer_user_id'), // S1; null only for a `verification.*` action by the verifier (T-966)
    action: text('action').notNull(), // S1
    subjectKind: text('subject_kind'), // S1
    subjectId: text('subject_id'), // S1
    traceId: text('trace_id').notNull(), // S0
    createdAt: timestamp('created_at', TZ).notNull().defaultNow(), // S1
  },
  (t) => [index('employer_audit_events_org_idx').on(t.orgId, t.createdAt)],
);

/** shared_test_copies (employer, T-965). Stand-in shared table with no grant to any role (D9); T-969 replaces it. */
export const sharedTestCopies = pgTable(
  'shared_test_copies',
  {
    id: pk(), // S0
    orgId: uuid('org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    shareState: text('share_state').notNull().default('shared'), // S1
    payload: jsonb('payload').notNull(), // S1 F
    ...timestamps(),
  },
  (t) => [index('shared_test_copies_org_idx').on(t.orgId)],
);

/**
 * employer_domain_claims (employer, T-966 part 1, migration 0106). One organisation's claim on one
 * registrable domain (D1). The token is stored only as its SHA-256 (D9). A partial unique index
 * makes two verified owners of one domain impossible (D4); the verifier role (D7) writes the
 * outcome columns, the employer role only reads the non-secret ones.
 */
export const employerDomainClaims = pgTable(
  'employer_domain_claims',
  {
    id: pk(), // S1
    orgId: uuid('org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    domain: text('domain').notNull(), // S1, registrable domain, lower case, A-labels
    method: text('method').notNull(), // S1: dns | file | school_contact
    side: text('side').notNull().default('hiring'), // S1: hiring | campus (T-836)
    tokenHash: tokenHash('token_hash').notNull(), // S2
    status: text('status').notNull().default('pending'), // S1
    flags: text('flags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`), // S1
    evidence: jsonb('evidence')
      .notNull()
      .default(sql`'{}'::jsonb`), // S1, booleans and codes only
    failCount: integer('fail_count').notNull().default(0), // S1
    lastCheckedAt: timestamp('last_checked_at', TZ), // S1
    verifiedAt: timestamp('verified_at', TZ), // S1
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    index('employer_domain_claims_org_idx').on(t.orgId),
    index('employer_domain_claims_domain_idx').on(t.domain),
    uniqueIndex('employer_domain_claims_verified_side_key')
      .on(t.domain, t.side)
      .where(sql`status = 'verified'`),
    uniqueIndex('employer_domain_claims_live_key')
      .on(t.orgId, t.domain)
      .where(sql`status IN ('pending', 'review', 'verified', 'disputed')`),
  ],
);

/**
 * employer_verification_disputes (employer side, no employer grant, T-966 part 1). Opened when a
 * second organisation claims a verified domain (D4); resolved only by staff. The employer role
 * holds no privilege on it; staff reach it through the admin app (part 4).
 */
export const employerVerificationDisputes = pgTable(
  'employer_verification_disputes',
  {
    id: pk(), // S1
    domain: text('domain').notNull(), // S1
    holderOrgId: uuid('holder_org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    claimantOrgId: uuid('claimant_org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    side: text('side').notNull().default('hiring'), // S1: hiring | campus (T-836)
    status: text('status').notNull().default('open'), // S1: open | resolved
    resolvedBy: uuid('resolved_by'), // S1, a staff user id; no foreign key (staff is the system side)
    reason: text('reason'), // S1, a code from a closed list
    resolvedAt: timestamp('resolved_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('employer_verification_disputes_holder_idx').on(t.holderOrgId),
    index('employer_verification_disputes_claimant_idx').on(t.claimantOrgId),
    uniqueIndex('employer_verification_disputes_open_side_key')
      .on(t.domain, t.side)
      .where(sql`status = 'open'`),
  ],
);

/**
 * org_affiliations (employer side, T-836 part 1c): a student organisation is verified by an
 * affiliation to a verified school organisation (T-835 3.2). Written only by the three affiliation
 * definers; either organisation of the pair reads it.
 */
export const orgAffiliations = pgTable(
  'org_affiliations',
  {
    id: pk(), // S1
    studentOrgId: uuid('student_org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    schoolOrgId: uuid('school_org_id').references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    schoolName: text('school_name'), // S1, a public school name, confirmed by staff
    state: text('state').notNull().default('requested'), // S1: requested | confirmed | ended
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => employerUsers.id), // S1
    confirmedBy: uuid('confirmed_by').references(() => employerUsers.id), // S1
    confirmedAt: timestamp('confirmed_at', TZ), // S1
    endsAt: timestamp('ends_at', TZ), // S1, 12 months after confirmation
    endedAt: timestamp('ended_at', TZ), // S1
    endReason: text('end_reason'), // S1, a code
    ...timestamps(),
  },
  (t) => [
    check('org_affiliations_state_ck', sql`${t.state} IN ('requested', 'confirmed', 'ended')`),
    check(
      'org_affiliations_school_ck',
      sql`(${t.schoolOrgId} IS NOT NULL) <> (${t.schoolName} IS NOT NULL)`,
    ),
    check(
      'org_affiliations_name_ck',
      sql`${t.schoolName} IS NULL OR length(btrim(${t.schoolName})) BETWEEN 1 AND 200`,
    ),
    check(
      'org_affiliations_reason_ck',
      sql`${t.endReason} IS NULL OR ${t.endReason} ~ '^[a-z_]{1,40}$'`,
    ),
    check(
      'org_affiliations_self_ck',
      sql`${t.schoolOrgId} IS NULL OR ${t.schoolOrgId} <> ${t.studentOrgId}`,
    ),
    uniqueIndex('org_affiliations_live_key')
      .on(t.studentOrgId)
      .where(sql`state IN ('requested', 'confirmed')`),
    index('org_affiliations_student_idx').on(t.studentOrgId),
    index('org_affiliations_school_idx').on(t.schoolOrgId, t.state),
    index('org_affiliations_requested_by_idx').on(t.requestedBy),
    index('org_affiliations_confirmed_by_idx').on(t.confirmedBy),
  ],
);
