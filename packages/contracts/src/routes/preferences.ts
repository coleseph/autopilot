import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';
import { CAREER_STAGES, GRADUATION_MONTH } from '../career';
import { WORK_TYPES } from '../start';

/** Job preferences per profile (T-204). One row per profile; PUT replaces the whole set. */
export const WorkMode = z.enum(['remote', 'hybrid', 'onsite']);
export const CompanySize = z.enum(['1-10', '11-50', '51-200', '201-1000', '1001-5000', '5000+']);
export const CompBasis = z.enum(['base', 'total']);

const Money = z.number().int().min(0).max(10_000_000);
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const LocationInput = strict({
  text: z.string().trim().min(1).max(100),
  radiusMiles: z.number().int().min(0).max(200).optional(),
});

export const PreferencesInput = strict({
  compFloor: Money.nullable().optional(),
  compTarget: Money.nullable().optional(),
  compCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  compBasis: CompBasis.optional(),
  locations: z.array(LocationInput).max(10).optional(),
  workModes: z.array(WorkMode).max(3).optional(),
  /** Unlike the other fields, absent leaves what is stored: older clients do not send it (T-869). */
  workTypes: z.array(z.enum(WORK_TYPES)).max(3).optional(),
  relocationOk: z.boolean().nullable().optional(),
  /** Like workTypes, absent leaves what is stored; null clears it (T-854). */
  careerStage: z.enum(CAREER_STAGES).nullable().optional(),
  graduation: z.string().regex(GRADUATION_MONTH).nullable().optional(),
  companySizes: z.array(CompanySize).max(6).optional(),
  industries: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  excludedCompanyIds: z.array(Id).max(200).optional(),
  /** Names are resolved to company ids by normalized name; unknown names come back in `unresolvedCompanyNames`. */
  excludedCompanyNames: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  visaSponsorshipNeeded: z.boolean().nullable().optional(),
  startDate: IsoDate.nullable().optional(),
});

export const ResolvedLocation = z.object({
  text: z.string(),
  kind: z.enum(['remote', 'city', 'state']),
  city: z.string().nullable(),
  region: z.string().nullable(),
  country: z.literal('US'),
  resolved: z.boolean(),
  radiusMiles: z.number().int(),
});

export const Preferences = z.object({
  profileId: Id,
  compFloor: z.number().int().nullable(),
  compTarget: z.number().int().nullable(),
  compCurrency: z.string(),
  compBasis: CompBasis,
  locations: z.array(ResolvedLocation),
  workModes: z.array(WorkMode),
  workTypes: z.array(z.enum(WORK_TYPES)).default([]),
  relocationOk: z.boolean().nullable(),
  careerStage: z.enum(CAREER_STAGES).nullable().default(null),
  graduation: z.string().regex(GRADUATION_MONTH).nullable().default(null),
  companySizes: z.array(CompanySize),
  industries: z.array(z.string()),
  excludedCompanies: z.array(z.object({ id: Id, name: z.string() })),
  unresolvedCompanyNames: z.array(z.string()),
  visaSponsorshipNeeded: z.boolean().nullable(),
  startDate: z.string().nullable(),
});
export type Preferences = z.infer<typeof Preferences>;

const Params = strict({ profileId: Id });
const AUTH: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'profile',
  idParam: 'profileId',
};

export const preferencesGet = defineContract({
  id: 'preferences.get',
  method: 'GET',
  path: '/v1/profiles/:profileId/preferences',
  params: Params,
  response: Preferences,
  auth: withMobile(AUTH),
});

export const preferencesPut = defineContract({
  id: 'preferences.put',
  method: 'PUT',
  path: '/v1/profiles/:profileId/preferences',
  params: Params,
  body: PreferencesInput,
  response: Preferences,
  auth: withMobile(AUTH),
});
