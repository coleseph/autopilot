/**
 * A student organisation's affiliation to a school (T-836 part 1c, docs/design/T-835.md 3.2). A
 * student organisation has no domain claim; a school organisation's owner vouches for it, or staff
 * do when the school is not on Autopilot. Paths sit under the organisation like every other
 * employer route, and reach only the two kinds of organisation that take part.
 */
import { z } from 'zod';
import { Id, strict } from './common';
import { defineContract, type AuthPolicy } from './route';

const OWNER: AuthPolicy = { kind: 'org_member', audiences: ['employer'], roles: ['owner'] };
const OrgParams = strict({ orgId: Id });
const AffiliationParams = strict({ orgId: Id, affiliationId: Id });
const Ok = z.object({ ok: z.literal(true) });
const SCHOOL_SIDE = ['student_org', 'school'] as const;

export const AFFILIATION_END_REASONS = [
  'school_ended',
  'student_org_ended',
  'officers_changed',
] as const;

export const EmployerAffiliation = z.object({
  id: Id,
  studentOrgId: Id,
  schoolOrgId: Id.nullable(),
  schoolName: z.string().nullable(),
  state: z.enum(['requested', 'confirmed', 'ended']),
  endsAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type EmployerAffiliation = z.infer<typeof EmployerAffiliation>;

const PATH = '/v1/employer/orgs/:orgId/affiliations';

export const employerAffiliationsList = defineContract({
  id: 'employer.affiliations.list',
  method: 'GET',
  path: PATH,
  params: OrgParams,
  response: z.object({ items: z.array(EmployerAffiliation) }),
  auth: OWNER,
  requiresVerifiedOrg: false, // a student organisation is unverified until a school vouches
  requiresOrgKind: SCHOOL_SIDE,
});

export const employerAffiliationsCreate = defineContract({
  id: 'employer.affiliations.create',
  method: 'POST',
  path: PATH,
  params: OrgParams,
  /** Exactly one of a school on Autopilot or the name of one that is not. */
  body: strict({
    schoolOrgId: Id.optional(),
    schoolName: z.string().trim().min(1).max(200).optional(),
  }).refine((b) => (b.schoolOrgId === undefined) !== (b.schoolName === undefined), {
    error: 'name one school',
  }),
  response: z.object({ id: Id }),
  auth: OWNER,
  rateLimit: 'employer_invite',
  requiresVerifiedOrg: false,
  requiresOrgKind: ['student_org'],
});

export const employerAffiliationsConfirm = defineContract({
  id: 'employer.affiliations.confirm',
  method: 'POST',
  path: `${PATH}/:affiliationId/confirm`,
  params: AffiliationParams,
  response: Ok,
  auth: OWNER,
  rateLimit: 'employer_invite',
  requiresVerifiedOrg: false, // the definer itself refuses a school that is not verified
  requiresOrgKind: ['school'],
});

export const employerAffiliationsEnd = defineContract({
  id: 'employer.affiliations.end',
  method: 'POST',
  path: `${PATH}/:affiliationId/end`,
  params: AffiliationParams,
  body: strict({ reason: z.enum(AFFILIATION_END_REASONS) }),
  response: Ok,
  auth: OWNER,
  requiresVerifiedOrg: false, // either side may end it, whatever its own status
  requiresOrgKind: SCHOOL_SIDE,
});

export const employerAffiliationRoutes = {
  employerAffiliationsList,
  employerAffiliationsCreate,
  employerAffiliationsConfirm,
  employerAffiliationsEnd,
} as const;
