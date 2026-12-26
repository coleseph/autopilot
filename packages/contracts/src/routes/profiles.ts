import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile, type CandidateAudience, type AuthPolicy } from '../route';

/** Profile (persona) contracts, docs/design/T-202.md section 9. Identity (legal name, phone, address) is never on a profile (S2, AB-07). */
export const Autonomy = z.enum(['manual', 'one_tap', 'auto']);
export type Autonomy = z.infer<typeof Autonomy>;

const ProfileName = z.string().trim().min(1).max(80);
const DailyCap = z.number().int().min(1).max(25);
const WeeklyCap = z.number().int().min(1).max(100);
const FitThreshold = z.number().min(50).max(100);
const ContactEmail = z.email().max(254);

export const ProfileTitleInput = strict({
  titleId: Id,
  seniorityLevelId: Id.nullable().optional(),
  priority: z.number().int().min(0).max(100).nullable().optional(),
});

export const ProfileTitle = z.object({
  titleId: Id,
  /** The catalog's title text, so a screen can name it without a second lookup. */
  title: z.string(),
  seniorityLevelId: Id.nullable(),
  priority: z.number().int().nullable(),
});

export const Profile = z.object({
  id: Id,
  name: z.string(),
  isDefault: z.boolean(),
  autonomy: Autonomy.nullable(),
  dailyCap: z.number().int().nullable(),
  weeklyCap: z.number().int().nullable(),
  fitThreshold: z.number().nullable(),
  contactEmailOverride: z.string().nullable(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  titles: z.array(ProfileTitle),
  resumeVariants: z.array(z.object({ id: Id, label: z.string(), isPrimary: z.boolean() })),
});
export type Profile = z.infer<typeof Profile>;

const ProfileParams = strict({ profileId: Id });
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };
const owner = (audiences: CandidateAudience[]): AuthPolicy => ({
  kind: 'owner',
  audiences,
  resource: 'profile',
  idParam: 'profileId',
});

export const profilesList = defineContract({
  id: 'profiles.list',
  method: 'GET',
  path: '/v1/profiles',
  query: strict({ includeArchived: z.enum(['true', 'false']).optional() }),
  response: z.object({ items: z.array(Profile) }),
  auth: withMobile({ kind: 'authenticated', audiences: ['web', 'extension'] }),
});

export const profilesCreate = defineContract({
  id: 'profiles.create',
  method: 'POST',
  path: '/v1/profiles',
  body: strict({
    name: ProfileName,
    // `auto` is set only through PATCH, which needs step-up.
    autonomy: z.enum(['manual', 'one_tap']).optional(),
    dailyCap: DailyCap.optional(),
    weeklyCap: WeeklyCap.optional(),
    fitThreshold: FitThreshold.optional(),
    contactEmailOverride: ContactEmail.optional(),
    titles: z.array(ProfileTitleInput).max(10).optional(),
  }),
  response: Profile,
  auth: withMobile(AUTH_WEB),
});

export const profilesGet = defineContract({
  id: 'profiles.get',
  method: 'GET',
  path: '/v1/profiles/:profileId',
  params: ProfileParams,
  response: Profile,
  auth: withMobile(owner(['web'])),
});

export const profilesUpdate = defineContract({
  id: 'profiles.update',
  method: 'PATCH',
  path: '/v1/profiles/:profileId',
  params: ProfileParams,
  // Server-owned fields (userId, isDefault, archivedAt) are not accepted. Setting autonomy to `auto` needs step-up, checked in the handler.
  body: strict({
    name: ProfileName.optional(),
    autonomy: Autonomy.nullable().optional(),
    dailyCap: DailyCap.nullable().optional(),
    weeklyCap: WeeklyCap.nullable().optional(),
    fitThreshold: FitThreshold.nullable().optional(),
    contactEmailOverride: ContactEmail.nullable().optional(),
  }),
  response: Profile,
  auth: withMobile(owner(['web'])),
});

export const profilesDuplicate = defineContract({
  id: 'profiles.duplicate',
  method: 'POST',
  path: '/v1/profiles/:profileId/duplicate',
  params: ProfileParams,
  response: Profile,
  auth: withMobile(owner(['web'])),
});

export const profilesArchive = defineContract({
  id: 'profiles.archive',
  method: 'POST',
  path: '/v1/profiles/:profileId/archive',
  params: ProfileParams,
  response: Profile,
  auth: withMobile(owner(['web'])),
});

export const profilesMakeDefault = defineContract({
  id: 'profiles.makeDefault',
  method: 'POST',
  path: '/v1/profiles/:profileId/make-default',
  params: ProfileParams,
  response: Profile,
  auth: withMobile(owner(['web'])),
});

export const profilesTitlesPut = defineContract({
  id: 'profiles.putTitles',
  method: 'PUT',
  path: '/v1/profiles/:profileId/titles',
  params: ProfileParams,
  body: strict({ titles: z.array(ProfileTitleInput).max(10) }),
  response: Profile,
  auth: withMobile(owner(['web'])),
});

const IntentKey = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9_]+$/);
const OverrideParams = strict({ profileId: Id, intentKey: IntentKey });

export const profilesOverridesPut = defineContract({
  id: 'profiles.putOverride',
  method: 'PUT',
  path: '/v1/profiles/:profileId/overrides/:intentKey',
  params: OverrideParams,
  body: strict({ value: z.string().min(1).max(4000) }),
  response: z.object({ intentKey: IntentKey, confirmedAt: z.iso.datetime() }),
  auth: withMobile(owner(['web'])),
});

export const profilesOverridesDelete = defineContract({
  id: 'profiles.deleteOverride',
  method: 'DELETE',
  path: '/v1/profiles/:profileId/overrides/:intentKey',
  params: OverrideParams,
  response: z.object({ deleted: z.boolean() }),
  auth: withMobile(owner(['web'])),
});

export const ResolutionKind = z.enum([
  'account',
  'profile_override',
  'user_answer',
  'pack',
  'compose',
  'needs_you',
]);

export const profilesResolved = defineContract({
  id: 'profiles.resolved',
  method: 'GET',
  path: '/v1/profiles/:profileId/resolved',
  params: ProfileParams,
  response: z.object({
    settings: z.object({
      autonomy: Autonomy,
      dailyCap: z.number().int(),
      weeklyCap: z.number().int(),
      fitThreshold: z.number(),
    }),
    allowance: z.object({ day: z.number().int(), week: z.number().int() }),
    // Kinds only, never values (S2/S3 stay out of this response).
    intents: z.array(
      z.object({
        key: z.string(),
        rule: z.enum(['account_only', 'profile_overridable', 'user_only']),
        kind: ResolutionKind,
        reason: z.string().optional(),
      }),
    ),
    ignoredOverrides: z.array(z.string()),
  }),
  auth: withMobile(owner(['web', 'extension'])),
});
