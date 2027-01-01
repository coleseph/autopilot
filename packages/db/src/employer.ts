/**
 * Employer data access (T-965 part 2). Every function takes the transaction withEmployerTx opened,
 * so it runs as `autopilot_employer` under RLS by organisation: a function never names the
 * organisation or the caller itself, the settings do. Writes the policies refuse change no row and
 * answer false, which the API turns into 404. Every change is audited through
 * employer_record_audit in the same transaction (D10).
 */
import { sql } from 'drizzle-orm';
import type { OrgRole } from '@autopilot/contracts';
import type { Tx } from './tx.js';

export interface EmployerMeRow {
  readonly id: string;
  readonly email: string;
  readonly displayName: string | null;
}

export interface EmployerOrgRow {
  readonly id: string;
  readonly name: string;
  readonly role: OrgRole;
  readonly verificationStatus: 'unverified' | 'pending' | 'verified' | 'rejected' | 'lapsed';
}

export interface EmployerMemberRow {
  readonly employerUserId: string;
  readonly email: string;
  readonly displayName: string | null;
  readonly role: OrgRole;
}

export interface EmployerInvitationRow {
  readonly id: string;
  readonly email: string;
  readonly role: OrgRole;
  readonly expiresAt: Date;
  readonly invitedBy: string;
}

async function rowsOf<T>(tx: Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(query)).rows as T[];
}

async function audit(
  tx: Tx,
  action: string,
  subject: { kind: string; id: string } | null,
  trace: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT employer_record_audit(${action}, ${subject?.kind ?? null}, ${subject?.id ?? null}, ${trace})`,
  );
}

/** The caller's own row, or null when the account is disabled or gone. */
export async function employerMe(tx: Tx): Promise<EmployerMeRow | null> {
  const rows = await rowsOf<EmployerMeRow>(
    tx,
    sql`SELECT id, email, display_name AS "displayName" FROM employer_users
         WHERE id = app_current_employer_user() AND status = 'active'`,
  );
  return rows[0] ?? null;
}

/** The organisation's kind is not one the route allows (T-835 3.1): the API answers 403 and does not say why. */
export class OrgKindError extends Error {
  readonly code = 'org_kind';
  constructor(readonly kind: string) {
    super(`the organisation is of kind ${kind}`);
    this.name = 'OrgKindError';
  }
}

/** The organisation is not verified, or its verification lapsed (T-966 D6): the API answers 403 `org_unverified`. */
export class OrgUnverifiedError extends Error {
  readonly code = 'org_unverified';
  constructor(readonly status: string) {
    super(`the organisation is ${status}, not verified`);
    this.name = 'OrgUnverifiedError';
  }
}

/**
 * The gate every route that publishes, receives or invites passes through (T-966 D6, build
 * condition 6 on #744). It reads `verification_status` live, in the request's own transaction and
 * never from a cache, so a lapse the verifier committed refuses the very next request. The
 * organisation is the one `withEmployerTx` confirmed a membership for.
 */
export async function requireVerifiedOrg(tx: Tx): Promise<void> {
  const rows = await rowsOf<{ status: string }>(
    tx,
    sql`SELECT verification_status AS status FROM employer_orgs WHERE id = app_current_employer_org()`,
  );
  const status = rows[0]?.status ?? 'unverified';
  if (status !== 'verified') throw new OrgUnverifiedError(status);
}

/**
 * Refuses unless the organisation the request is for is one of `allowed` kinds. Read in the
 * request's own transaction, never from a cache, like `requireVerifiedOrg`.
 */
export async function requireOrgKind(tx: Tx, allowed: readonly string[]): Promise<void> {
  const rows = await rowsOf<{ kind: string }>(
    tx,
    sql`SELECT kind FROM employer_orgs WHERE id = app_current_employer_org()`,
  );
  const kind = rows[0]?.kind ?? 'none';
  if (!allowed.includes(kind)) throw new OrgKindError(kind);
}

/** The organisation picker: the caller's own memberships (employer_orgs_of). */
export async function employerOrgsOf(tx: Tx): Promise<EmployerOrgRow[]> {
  return rowsOf<EmployerOrgRow>(
    tx,
    sql`SELECT org_id AS id, name, role, verification_status AS "verificationStatus" FROM employer_orgs_of()`,
  );
}

/** Creates an organisation with the caller as its only owner (audited by the definer). */
export async function employerCreateOrg(
  tx: Tx,
  name: string,
  trace: string,
  kind: 'employer' | 'school' | 'student_org' = 'employer',
): Promise<string> {
  const rows = await rowsOf<{ id: string }>(
    tx,
    sql`SELECT employer_create_org(${name}, ${kind}, ${trace}) AS id`,
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('employer_create_org returned no id');
  return id;
}

/** The members of the current organisation. */
export async function employerMemberList(tx: Tx): Promise<EmployerMemberRow[]> {
  return rowsOf<EmployerMemberRow>(
    tx,
    sql`SELECT m.employer_user_id AS "employerUserId", u.email, u.display_name AS "displayName", m.role
          FROM employer_memberships m JOIN employer_users u ON u.id = m.employer_user_id
         ORDER BY u.email, m.employer_user_id`,
  );
}

/** Changes a member's role. False when there is no such member here (or the caller is no owner). */
export async function employerSetMemberRole(
  tx: Tx,
  memberId: string,
  role: OrgRole,
  trace: string,
): Promise<boolean> {
  const res = await tx.execute(
    sql`UPDATE employer_memberships SET role = ${role} WHERE employer_user_id = ${memberId}`,
  );
  if ((res.rowCount ?? 0) === 0) return false;
  await audit(tx, `member.role_${role}`, { kind: 'member', id: memberId }, trace);
  return true;
}

/** Removes a member. False when there is no such member here (or the caller is no owner). */
export async function employerRemoveMember(
  tx: Tx,
  memberId: string,
  trace: string,
): Promise<boolean> {
  const res = await tx.execute(
    sql`DELETE FROM employer_memberships WHERE employer_user_id = ${memberId}`,
  );
  if ((res.rowCount ?? 0) === 0) return false;
  await audit(tx, 'member.remove', { kind: 'member', id: memberId }, trace);
  return true;
}

/** Pending invitations of the current organisation (never the token hash). */
export async function employerPendingInvitations(tx: Tx): Promise<EmployerInvitationRow[]> {
  const rows = await rowsOf<
    Omit<EmployerInvitationRow, 'expiresAt'> & { expiresAt: string | Date }
  >(
    tx,
    sql`SELECT id, email, role, expires_at AS "expiresAt", invited_by AS "invitedBy"
          FROM employer_invitations
         WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
         ORDER BY created_at, id`,
  );
  // Raw queries return timestamps as text under the Drizzle driver.
  return rows.map((r) => ({ ...r, expiresAt: new Date(r.expiresAt) }));
}

export type CreateInvitationResult =
  | { readonly kind: 'created'; readonly id: string; readonly expiresAt: Date }
  | { readonly kind: 'pending_exists' }
  | { readonly kind: 'daily_cap' };

/**
 * Invitations an organisation may create in 24 hours (D12). Counted here, after the owner policy
 * admitted the caller, so a stranger's refused request never uses the organisation's budget.
 */
const EMPLOYER_INVITES_PER_DAY = 50;

/**
 * Invites an email into the current organisation. An expired pending invitation for the same
 * email is revoked first, so the one-pending rule does not block a fresh one.
 */
export async function employerCreateInvitation(
  tx: Tx,
  input: {
    readonly orgId: string;
    readonly invitedBy: string;
    readonly email: string;
    readonly role: OrgRole;
    readonly tokenHash: Uint8Array;
  },
  trace: string,
): Promise<CreateInvitationResult> {
  const email = input.email.toLowerCase();
  // The organisation row lock serialises concurrent creates, so the count below is exact.
  await tx.execute(sql`SELECT 1 FROM employer_orgs WHERE id = ${input.orgId} FOR UPDATE`);
  const recent = await rowsOf<{ n: number }>(
    tx,
    sql`SELECT count(*)::int AS n FROM employer_invitations
         WHERE org_id = ${input.orgId} AND created_at > now() - interval '24 hours'`,
  );
  if ((recent[0]?.n ?? 0) >= EMPLOYER_INVITES_PER_DAY) return { kind: 'daily_cap' };
  const expired = await rowsOf<{ id: string }>(
    tx,
    sql`UPDATE employer_invitations SET revoked_at = now()
         WHERE org_id = ${input.orgId} AND email = ${email}
           AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at <= now()
         RETURNING id`,
  );
  for (const old of expired) {
    await audit(tx, 'invitation.expire_revoke', { kind: 'invitation', id: old.id }, trace);
  }
  const rows = await rowsOf<{ id: string; expiresAt: string | Date }>(
    tx,
    sql`INSERT INTO employer_invitations (org_id, email, role, token_hash, expires_at, invited_by)
        VALUES (${input.orgId}, ${email}, ${input.role}, ${Buffer.from(input.tokenHash)},
                now() + interval '7 days', ${input.invitedBy})
        ON CONFLICT DO NOTHING
        RETURNING id, expires_at AS "expiresAt"`,
  );
  const row = rows[0];
  if (row === undefined) return { kind: 'pending_exists' };
  await audit(tx, 'invitation.create', { kind: 'invitation', id: row.id }, trace);
  return { kind: 'created', id: row.id, expiresAt: new Date(row.expiresAt) };
}

/** Revokes a pending invitation. False when there is none with that id here. */
export async function employerRevokeInvitation(
  tx: Tx,
  invitationId: string,
  trace: string,
): Promise<boolean> {
  const res = await tx.execute(
    sql`UPDATE employer_invitations SET revoked_at = now()
         WHERE id = ${invitationId} AND accepted_at IS NULL AND revoked_at IS NULL`,
  );
  if ((res.rowCount ?? 0) === 0) return false;
  await audit(tx, 'invitation.revoke', { kind: 'invitation', id: invitationId }, trace);
  return true;
}

/** Accepts an invitation for the caller; null for every kind of failure (D8). */
export async function employerAcceptInvitation(
  tx: Tx,
  tokenHash: Uint8Array,
  trace: string,
): Promise<string | null> {
  const rows = await rowsOf<{ org: string | null }>(
    tx,
    sql`SELECT employer_accept_invitation(${Buffer.from(tokenHash)}, ${trace}) AS org`,
  );
  return rows[0]?.org ?? null;
}
