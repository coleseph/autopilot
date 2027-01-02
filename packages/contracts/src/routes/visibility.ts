import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Candidate visibility (T-975, docs/design/T-975.md section 5): let employers find me, anonymously.
 * Off until the person opts in; the card is coarse and anonymous; every opt-in lasts 60 days and ends
 * on its own; stopping removes the card at once. Self-ID answers never take part. The phone uses the same
 * five routes (T-975 part 4b).
 */
const WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

/** Which facts the person lets the card show. Role and level are always on, so they are not listed. */
export const VisibilityFacts = strict({
  skills: z.boolean(),
  region: z.boolean(),
  workModes: z.boolean(),
  relocationOk: z.boolean(),
  activeThisMonth: z.boolean(),
});
export type VisibilityFacts = z.infer<typeof VisibilityFacts>;

export const VisibilityBlockSource = z.enum(['current_job', 'past_job', 'added']);

export const VisibilityBlockInput = strict({ companyId: Id, source: VisibilityBlockSource });

export const VisibilityBlockView = strict({
  companyId: Id,
  name: z.string(),
  source: VisibilityBlockSource,
});

/** The card as an employer would see it. No id, no name, no employer. */
export const VisibilityCardView = strict({
  shown: z.boolean(),
  roleFamily: z.string(),
  levelBand: z.enum(['entry', 'mid', 'senior', 'staff_plus']),
  regionCode: z.string().nullable(),
  skillKeys: z.array(z.string()),
  workModes: z.array(z.enum(['remote', 'hybrid', 'onsite'])),
  relocationOk: z.boolean().nullable(),
  activeThisMonth: z.boolean().nullable(),
});
export type VisibilityCardView = z.infer<typeof VisibilityCardView>;

export const VisibilityView = strict({
  /** `off` until the person has ever opted in. */
  status: z.enum(['off', 'active', 'expired', 'withdrawn']),
  chosenFacts: VisibilityFacts,
  optedInAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  /** Null while no card stands, and while the person is not visible. */
  card: VisibilityCardView.nullable(),
  /** Why no employer can see the card yet, when that is so. */
  heldReason: z.enum(['too_few_in_group', 'incomplete_profile']).nullable(),
  blocks: z.array(VisibilityBlockView),
});
export type VisibilityView = z.infer<typeof VisibilityView>;

export const visibilityGet = defineContract({
  id: 'visibility.get',
  method: 'GET',
  path: '/v1/visibility',
  response: VisibilityView,
  auth: withMobile(WEB),
});

/**
 * What the screen was showing when the person pressed save: the status and the blocked company ids.
 * The service compares it with the rows under a lock and refuses with a `changed_elsewhere` conflict
 * when they differ, so an old screen can neither turn visibility back on nor drop a newer block.
 */
export const VisibilitySeen = strict({
  status: z.enum(['off', 'active', 'expired', 'withdrawn']),
  blockedCompanyIds: z.array(Id).max(200),
});
export type VisibilitySeen = z.infer<typeof VisibilitySeen>;

/** Opts in, or changes the facts and the block list of an active visibility (the 60 days stay). */
export const visibilityPut = defineContract({
  id: 'visibility.put',
  method: 'PUT',
  path: '/v1/visibility',
  body: strict({
    chosenFacts: VisibilityFacts,
    blocks: z.array(VisibilityBlockInput).max(200),
    /** The person has read that blocking lowers the risk and cannot remove it (design section 1, step 3). */
    warningAcknowledged: z.literal(true),
    seen: VisibilitySeen,
  }),
  response: VisibilityView,
  auth: withMobile(WEB),
});

export const visibilityRenew = defineContract({
  id: 'visibility.renew',
  method: 'POST',
  path: '/v1/visibility/renew',
  response: VisibilityView,
  auth: withMobile(WEB),
});

/** Stop: no confirmation step. The card is gone before the response. */
export const visibilityWithdraw = defineContract({
  id: 'visibility.withdraw',
  method: 'POST',
  path: '/v1/visibility/withdraw',
  response: VisibilityView,
  auth: withMobile(WEB),
});

export const VisibilityBlockSuggestions = strict({
  matches: z.array(
    strict({ companyId: Id, name: z.string(), source: z.enum(['current_job', 'past_job']) }),
  ),
  /** Employers we could not match to a company. They are never blocked silently: add them by search. */
  unmatched: z.array(z.string()),
});
export type VisibilityBlockSuggestions = z.infer<typeof VisibilityBlockSuggestions>;

export const visibilityBlockSuggestions = defineContract({
  id: 'visibility.blockSuggestions',
  method: 'GET',
  path: '/v1/visibility/block-suggestions',
  response: VisibilityBlockSuggestions,
  auth: withMobile(WEB),
});

/** The five routes under one name, so the route table stays under its line limit. */
export const visibilityRoutes = {
  'visibility.get': visibilityGet,
  'visibility.put': visibilityPut,
  'visibility.renew': visibilityRenew,
  'visibility.withdraw': visibilityWithdraw,
  'visibility.blockSuggestions': visibilityBlockSuggestions,
} as const;
