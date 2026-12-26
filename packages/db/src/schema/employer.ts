/**
 * Employer accounts (T-965, ADR-0035), migrations 0102 and 0103. Kept apart from candidate data: no table here
 * has a user_id or any key to a candidate table, and only the employer role holds a grant on them
 * (scoped by organisation with RLS; see table-owners.ts). Classes are in the T-005 register.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  index,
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
    createdBy: uuid('created_by')
      .notNull()
      .references(() => employerUsers.id), // S1
    ...timestamps(),
  },
  (t) => [index('employer_orgs_created_by_idx').on(t.createdBy)],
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
    employerUserId: uuid('employer_user_id').notNull(), // S1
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
