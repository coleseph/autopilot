import { z } from 'zod';
import { Id, strict } from '../common';
import { LaneSchema } from '../applications';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Save and hide a job role (T-962). A mark belongs to the person and stays on the role they acted on
 * (T-961 D2). Hiding takes the role out of this person's search results and nothing else; saving keeps
 * it on their Saved tab. Turning a mark off is the Undo. The answer says which role now holds the mark
 * (a merged role is followed to its survivor) and whether it is on.
 */
const AUTH: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const ROLE_MARK_MAX = 500;

export const RoleMarkBody = strict({ on: z.boolean() });
export const RoleMarkResult = z.object({ roleId: Id, on: z.boolean() });
export type RoleMarkResult = z.infer<typeof RoleMarkResult>;

export const rolesSave = defineContract({
  id: 'roles.save',
  method: 'POST',
  path: '/v1/roles/:roleId/save',
  params: strict({ roleId: Id }),
  body: RoleMarkBody,
  response: RoleMarkResult,
  auth: withMobile(AUTH),
  rateLimit: 'job_search',
});

export const rolesHide = defineContract({
  id: 'roles.hide',
  method: 'POST',
  path: '/v1/roles/:roleId/hide',
  params: strict({ roleId: Id }),
  body: RoleMarkBody,
  response: RoleMarkResult,
  auth: withMobile(AUTH),
  rateLimit: 'job_search',
});

/** The roles the person marked, newest first, with the facts a list needs. */
export const RoleMarkList = z.object({ roleIds: z.array(Id) });
export const rolesMarked = defineContract({
  id: 'roles.marked',
  method: 'GET',
  path: '/v1/roles/marked/:kind',
  params: strict({ kind: z.enum(['saved', 'hidden']) }),
  response: RoleMarkList,
  auth: withMobile(AUTH),
  rateLimit: 'job_search',
});

/**
 * Apply from a search result (T-962). Only a role the matcher has already scored for this profile can
 * be applied to: the call finds that match and takes the same path as accepting it from the queue
 * (`reserveFromMatch`: caps, duplicates, cooldown), so it is never a new way to send. A role with no
 * match answers 409 `not_scored` until the scoring request part lands.
 */
export const rolesApply = defineContract({
  id: 'roles.apply',
  method: 'POST',
  path: '/v1/profiles/:profileId/roles/:roleId/apply',
  params: strict({ profileId: Id, roleId: Id }),
  response: z.object({
    applicationId: Id,
    lane: LaneSchema,
    created: z.boolean(),
    remaining: z.object({ day: z.number().int(), week: z.number().int() }),
  }),
  auth: withMobile({
    kind: 'owner',
    audiences: ['web'],
    resource: 'profile',
    idParam: 'profileId',
  }),
  rateLimit: 'job_search',
});
