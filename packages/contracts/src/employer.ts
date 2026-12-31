/**
 * Employer API contracts (T-965 part 2, docs/design/T-965.md D2). Served only by the employer API
 * process (apps/api server-employer), never by the candidate one: every route here is an
 * `employer_authenticated` or `org_member` route, or a public employer auth path. The candidate
 * route table (`routes`) holds none of them, and no route here names a candidate audience.
 *
 * Organisation routes carry the organisation in the `orgId` path parameter; the employer router
 * checks the caller's live membership for it in the same transaction (withEmployerTx), and answers
 * 404 for an organisation that is missing or someone else's.
 */
import { z } from 'zod';
import { Id, strict } from './common';
import {
  defineContract,
  ORG_ROLES,
  type AuthPolicy,
  type OrgRole,
  type RouteContract,
} from './route';

/** For apps/employer, which imports only this module of the contracts (D11). */
export { WORKOS_AUTHORIZE_URL } from './workos';
/** T-802's wire format, so the employer web app signs the visitor address as the candidate web does. */
export {
  CLIENT_ASSERTION_HEADER,
  CLIENT_ASSERTION_MAX_UA_BYTES,
  clientAssertionInput,
  type ClientAssertionPayload,
} from './client-assertion';
export { normalizeClientAddress } from './client-address';
export type { OrgRole, RouteContract };
/** What a contract's response parses to. */
export type ResponseOf<C extends RouteContract> = z.infer<C['response']>;

/**
 * A path whose route publishes or reopens a job, receives an application, searches or invites
 * candidates, or joins a fair (T-966 D6). It is the second check: the router already refuses an
 * `org_member` route that does not state `requiresVerifiedOrg`, and refuses `false` on these paths.
 * Team invitations (`/invitations`) are not here: an unverified organisation may invite its own
 * members (D6), and T-977's candidate invitations state `true` on their own contract.
 */
export const REACHES_CANDIDATES_PATH =
  /\/(publish|reopen|applications|candidates|candidate-invites|search|fairs|booths)(\/|$)/u;

/** Paths of the employer process reachable without a session (sign-in and its callback). */
export const EMPLOYER_PUBLIC_PATHS = ['/v1/employer/auth/*', '/healthz', '/readyz'] as const;

export const OrgRoleSchema = z.enum(ORG_ROLES);
export const VerificationStatus = z.enum([
  'unverified',
  'pending',
  'verified',
  'rejected',
  'lapsed',
]);
const OrgName = z.string().trim().min(1).max(200);
const Email = z.email().max(320);
/** 32 random bytes, base64url: the invitation token shown once to the owner (D8). */
export const InvitationToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const SIGNED_IN: AuthPolicy = { kind: 'employer_authenticated', audiences: ['employer'] };
const member = (...roles: OrgRole[]): AuthPolicy => ({
  kind: 'org_member',
  audiences: ['employer'],
  roles,
});
const ANY_MEMBER = member('owner', 'recruiter', 'viewer');
const OWNER = member('owner');
const Ok = z.object({ ok: z.literal(true) });

const OrgParams = strict({ orgId: Id });
const MemberParams = strict({ orgId: Id, memberId: Id });
const InvitationParams = strict({ orgId: Id, invitationId: Id });
const ClaimParams = strict({ orgId: Id, claimId: Id });

export const EmployerMe = z.object({
  id: Id,
  email: z.string(),
  displayName: z.string().nullable(),
});

export const EmployerOrg = z.object({
  id: Id,
  name: z.string(),
  role: OrgRoleSchema,
  verificationStatus: VerificationStatus,
});

export const EmployerMember = z.object({
  employerUserId: Id,
  email: z.string(),
  displayName: z.string().nullable(),
  role: OrgRoleSchema,
});

export const EmployerInvitation = z.object({
  id: Id,
  email: z.string(),
  role: OrgRoleSchema,
  expiresAt: z.iso.datetime(),
  invitedBy: Id,
});

export const employerMe = defineContract({
  id: 'employer.me',
  method: 'GET',
  path: '/v1/employer/me',
  response: EmployerMe,
  auth: SIGNED_IN,
});

export const employerOrgsList = defineContract({
  id: 'employer.orgs.list',
  method: 'GET',
  path: '/v1/employer/orgs',
  response: z.object({ items: z.array(EmployerOrg) }),
  auth: SIGNED_IN,
});

export const employerOrgsCreate = defineContract({
  id: 'employer.orgs.create',
  method: 'POST',
  path: '/v1/employer/orgs',
  body: strict({ name: OrgName }),
  response: z.object({ id: Id }),
  auth: SIGNED_IN,
  rateLimit: 'employer_org',
});

export const employerMembersList = defineContract({
  id: 'employer.members.list',
  method: 'GET',
  path: '/v1/employer/orgs/:orgId/members',
  params: OrgParams,
  response: z.object({ items: z.array(EmployerMember) }),
  auth: ANY_MEMBER,
  requiresVerifiedOrg: false, // team management stays open to an unverified organisation (T-966 D6)
});

export const employerMembersUpdate = defineContract({
  id: 'employer.members.update',
  method: 'PATCH',
  path: '/v1/employer/orgs/:orgId/members/:memberId',
  params: MemberParams,
  body: strict({ role: OrgRoleSchema }),
  response: Ok,
  auth: OWNER,
  requiresVerifiedOrg: false, // team management stays open to an unverified organisation (T-966 D6)
});

export const employerMembersRemove = defineContract({
  id: 'employer.members.remove',
  method: 'DELETE',
  path: '/v1/employer/orgs/:orgId/members/:memberId',
  params: MemberParams,
  response: Ok,
  auth: OWNER,
  requiresVerifiedOrg: false, // team management stays open to an unverified organisation (T-966 D6)
});

export const employerInvitationsList = defineContract({
  id: 'employer.invitations.list',
  method: 'GET',
  path: '/v1/employer/orgs/:orgId/invitations',
  params: OrgParams,
  response: z.object({ items: z.array(EmployerInvitation) }),
  auth: OWNER,
  requiresVerifiedOrg: false, // team management stays open to an unverified organisation (T-966 D6)
});

export const employerInvitationsCreate = defineContract({
  id: 'employer.invitations.create',
  method: 'POST',
  path: '/v1/employer/orgs/:orgId/invitations',
  params: OrgParams,
  body: strict({ email: Email, role: OrgRoleSchema }),
  /** The token is returned this once and never stored (only its SHA-256 is). */
  response: z.object({ id: Id, token: InvitationToken, expiresAt: z.iso.datetime() }),
  auth: OWNER,
  rateLimit: 'employer_invite',
  requiresVerifiedOrg: false, // team management stays open to an unverified organisation (T-966 D6)
});

export const employerInvitationsRevoke = defineContract({
  id: 'employer.invitations.revoke',
  method: 'DELETE',
  path: '/v1/employer/orgs/:orgId/invitations/:invitationId',
  params: InvitationParams,
  response: Ok,
  auth: OWNER,
  requiresVerifiedOrg: false, // team management stays open to an unverified organisation (T-966 D6)
});

export const employerInvitationsAccept = defineContract({
  id: 'employer.invitations.accept',
  method: 'POST',
  path: '/v1/employer/invitations/accept',
  body: strict({ token: InvitationToken }),
  response: z.object({ orgId: Id }),
  auth: SIGNED_IN,
  rateLimit: 'employer_auth',
});

/** T-966 part 3b: a domain claim as its organisation sees it. Never the token, never evidence text. */
export const CLAIM_METHODS = ['dns', 'file'] as const;
export const ClaimStatusSchema = z.enum([
  'pending',
  'review',
  'verified',
  'rejected',
  'disputed',
  'lapsed',
  'expired',
]);
export const ClaimFlagSchema = z.enum([
  'free_mail',
  'look_alike',
  'new_domain',
  'no_business_record',
  'already_claimed',
]);
export const EmployerClaim = z.object({
  id: Id,
  domain: z.string(),
  method: z.enum(CLAIM_METHODS),
  status: ClaimStatusSchema,
  flags: z.array(ClaimFlagSchema),
  failCount: z.int().min(0),
  lastCheckedAt: z.iso.datetime().nullable(),
  verifiedAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});
export type EmployerClaim = z.infer<typeof EmployerClaim>;
/** 32 random bytes in unpadded base32 (T-966 D9): what goes in the TXT record or the file. */
export const ClaimToken = z.string().regex(/^[A-Z2-7]{52}$/);

export const employerClaimsList = defineContract({
  id: 'employer.claims.list',
  method: 'GET',
  path: '/v1/employer/orgs/:orgId/claims',
  params: OrgParams,
  response: z.object({ items: z.array(EmployerClaim) }),
  auth: OWNER,
  requiresVerifiedOrg: false, // an unverified organisation is the one that files claims (T-966 D6)
});

export const employerClaimsCreate = defineContract({
  id: 'employer.claims.create',
  method: 'POST',
  path: '/v1/employer/orgs/:orgId/claims',
  params: OrgParams,
  body: strict({ domain: z.string().trim().min(3).max(253), method: z.enum(CLAIM_METHODS) }),
  /** The token is returned this once and never stored (only its SHA-256 is). */
  response: z.object({
    id: Id,
    domain: z.string(),
    method: z.enum(CLAIM_METHODS),
    token: ClaimToken,
    /** What to publish: the record name and value for DNS, the address and the file's text for a file. */
    instructions: z.object({ where: z.string(), value: z.string() }),
    expiresAt: z.iso.datetime(),
  }),
  auth: OWNER,
  rateLimit: 'employer_invite',
  requiresVerifiedOrg: false, // an unverified organisation is the one that files claims (T-966 D6)
});

export const employerClaimsCheck = defineContract({
  id: 'employer.claims.check',
  method: 'POST',
  path: '/v1/employer/orgs/:orgId/claims/:claimId/check',
  params: ClaimParams,
  response: Ok,
  auth: OWNER,
  rateLimit: 'employer_invite',
  requiresVerifiedOrg: false, // an unverified organisation is the one that files claims (T-966 D6)
});

export const employerClaimsWithdraw = defineContract({
  id: 'employer.claims.withdraw',
  method: 'DELETE',
  path: '/v1/employer/orgs/:orgId/claims/:claimId',
  params: ClaimParams,
  response: Ok,
  auth: OWNER,
  requiresVerifiedOrg: false, // an unverified organisation is the one that files claims (T-966 D6)
});

/**
 * Employer sign-in (part 2b, D3) with the employer's own WorkOS client: the employer web app asks
 * for the provider URL, the provider sends the browser back to the web app, and the web app hands
 * the code and state to the callback. These talk to the provider, so they run outside a
 * transaction (externalIo), which the employer router allows under /v1/employer/auth/ only.
 */
export const employerAuthSignIn = defineContract({
  id: 'employer.auth.sign_in',
  method: 'GET',
  path: '/v1/employer/auth/sign-in',
  response: z.object({ authorizationUrl: z.string() }),
  auth: { kind: 'public' },
  externalIo: true,
  rateLimit: 'employer_auth',
});

export const employerAuthCallback = defineContract({
  id: 'employer.auth.callback',
  method: 'GET',
  path: '/v1/employer/auth/callback',
  query: strict({ code: z.string().min(1).max(512), state: z.string().min(1).max(256) }),
  response: z.object({ status: z.enum(['signed_in']) }),
  auth: { kind: 'public' },
  externalIo: true,
  rateLimit: 'employer_auth',
});

export const employerAuthSignOut = defineContract({
  id: 'employer.auth.sign_out',
  method: 'POST',
  path: '/v1/employer/auth/sign-out',
  response: z.object({ ok: z.literal(true) }),
  auth: SIGNED_IN,
  externalIo: true,
  rateLimit: 'employer_auth',
});

// T-967 part 3: claim or link the jobs we crawled. Every route needs a verified organisation (D11).
const PermissionParams = strict({ orgId: Id, permissionId: Id });
const RECRUITING = member('owner', 'recruiter');
export const DELIVERY_CHOICES = ['in_app', 'email', 'hiring_system'] as const;
/** The permission text is held by the server by version, so the stored words are never a client's. */
export const PermissionTextVersion = z.string().regex(/^[a-z0-9._-]{1,40}$/);

const BASE_PERMISSION_TEXT =
  'We give Autopilot permission to read the jobs on our careers board and to show the ones we pick, with our company name, on its job pages. We can withdraw this at any time, and the jobs go back to how they were before.';
/** The text an owner sees at the tap, by version; a version is never edited, a new one is added. */
export const PERMISSION_TEXTS = {
  v1: BASE_PERMISSION_TEXT,
  'v1-description': `${BASE_PERMISSION_TEXT} This includes showing the full job description.`,
} as const;

export const EmployerLink = z.object({
  id: Id,
  url: z.string(),
  status: z.enum(['pending', 'reading', 'listing', 'listed', 'refused', 'failed']),
  code: z.string().nullable(),
  jobCount: z.int().min(0).nullable(),
  createdAt: z.iso.datetime(),
});
export const EmployerPermission = z.object({
  id: Id,
  companyId: Id,
  textVersion: z.string(),
  showsDescription: z.boolean(),
  grantedAt: z.iso.datetime(),
  withdrawnAt: z.iso.datetime().nullable(),
  claimedJobs: z.int().min(0),
});

export const employerLinksList = defineContract({
  id: 'employer.links.list',
  method: 'GET',
  path: '/v1/employer/orgs/:orgId/links',
  params: OrgParams,
  response: z.object({ items: z.array(EmployerLink) }),
  auth: ANY_MEMBER,
  requiresVerifiedOrg: true,
});

export const employerLinksCreate = defineContract({
  id: 'employer.links.create',
  method: 'POST',
  path: '/v1/employer/orgs/:orgId/links',
  params: OrgParams,
  body: strict({ url: z.string().trim().min(8).max(2048) }),
  /** The worker reads the link later; this answers at once. */
  response: z.object({ id: Id }),
  auth: RECRUITING,
  rateLimit: 'employer_invite',
  requiresVerifiedOrg: true,
});

export const employerCompaniesList = defineContract({
  id: 'employer.companies.list',
  method: 'GET',
  path: '/v1/employer/orgs/:orgId/companies',
  params: OrgParams,
  response: z.object({ items: z.array(z.object({ companyId: Id, name: z.string() })) }),
  auth: ANY_MEMBER,
  requiresVerifiedOrg: true,
});

export const employerPermissionsList = defineContract({
  id: 'employer.permissions.list',
  method: 'GET',
  path: '/v1/employer/orgs/:orgId/permissions',
  params: OrgParams,
  response: z.object({ items: z.array(EmployerPermission) }),
  auth: ANY_MEMBER,
  requiresVerifiedOrg: true,
});

export const employerPermissionsGrant = defineContract({
  id: 'employer.permissions.grant',
  method: 'POST',
  path: '/v1/employer/orgs/:orgId/permissions',
  params: OrgParams,
  body: strict({ companyId: Id, showsDescription: z.boolean() }),
  response: z.object({ id: Id, textVersion: z.string() }),
  auth: OWNER,
  rateLimit: 'employer_invite',
  requiresVerifiedOrg: true,
});

export const employerPermissionsWithdraw = defineContract({
  id: 'employer.permissions.withdraw',
  method: 'POST',
  path: '/v1/employer/orgs/:orgId/permissions/:permissionId/withdraw',
  params: PermissionParams,
  response: z.object({ released: z.int().min(0) }),
  auth: OWNER,
  rateLimit: 'employer_invite',
  requiresVerifiedOrg: true,
});

export const employerJobsClaimable = defineContract({
  id: 'employer.jobs.claimable',
  method: 'GET',
  path: '/v1/employer/orgs/:orgId/permissions/:permissionId/claimable',
  params: PermissionParams,
  response: z.object({ items: z.array(z.object({ jobId: Id, title: z.string() })) }),
  auth: RECRUITING,
  requiresVerifiedOrg: true,
});

export const employerJobsClaim = defineContract({
  id: 'employer.jobs.claim',
  method: 'POST',
  path: '/v1/employer/orgs/:orgId/permissions/:permissionId/claim',
  params: PermissionParams,
  body: strict({ jobIds: z.array(Id).min(1).max(200) }),
  response: z.object({ claimed: z.int().min(0) }),
  auth: RECRUITING,
  rateLimit: 'employer_invite',
  requiresVerifiedOrg: true,
});

export const employerDeliveryChoose = defineContract({
  id: 'employer.delivery.choose',
  method: 'POST',
  path: '/v1/employer/orgs/:orgId/delivery',
  params: OrgParams,
  body: strict({ choice: z.enum(DELIVERY_CHOICES) }),
  response: z.object({ updated: z.int().min(0) }),
  auth: RECRUITING,
  rateLimit: 'employer_invite',
  requiresVerifiedOrg: true,
});

/** The employer route table: the only routes the employer process registers. */
export const employerRoutes = {
  employerAuthSignIn,
  employerAuthCallback,
  employerAuthSignOut,
  employerMe,
  employerOrgsList,
  employerOrgsCreate,
  employerMembersList,
  employerMembersUpdate,
  employerMembersRemove,
  employerInvitationsList,
  employerInvitationsCreate,
  employerInvitationsRevoke,
  employerInvitationsAccept,
  employerClaimsList,
  employerClaimsCreate,
  employerClaimsCheck,
  employerClaimsWithdraw,
  employerLinksList,
  employerLinksCreate,
  employerPermissionsList,
  employerPermissionsGrant,
  employerPermissionsWithdraw,
  employerJobsClaimable,
  employerJobsClaim,
  employerDeliveryChoose,
  employerCompaniesList,
} as const;
