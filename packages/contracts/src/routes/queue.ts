import { z } from 'zod';
import { Id, strict } from '../common';
import { LaneSchema } from '../applications';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Ranked queue (T-311): a profile's scored jobs in strength order, with their provisional lane,
 * the caps left, and why other jobs are held back. Accepting reserves an application against the
 * caps in the same transaction; skipping records a closed reason for tuning.
 */
const Code = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/);

export const QueueItem = z.object({
  matchId: Id,
  jobId: Id,
  title: z.string(),
  company: z.string().nullable(),
  fit: z.number(),
  strength: z.object({
    score: z.number(),
    factors: z.object({
      fit: z.number(),
      materials: z.number(),
      timing: z.number(),
      warmPath: z.number(),
    }),
  }),
  lane: LaneSchema,
  /** T-310 reason codes, in rule order; empty only for Auto. */
  laneReasons: z.array(Code),
  /** Days since the posting appeared; null when unknown. */
  ageDays: z.int().min(0).nullable(),
  /** T-307 ghost-risk score, 0 to 1; null before the job has been scored. */
  ghostScore: z.number().min(0).max(1).nullable(),
  ghostReasons: z.array(Code),
  /** What the posting requires (work authorization, clearance, on-site, ...), for the user to check. */
  knockouts: z.array(
    z.object({
      kind: z.enum(['citizenship', 'clearance', 'licence', 'on_site', 'no_sponsorship', 'other']),
      detail: z.string().nullable(),
    }),
  ),
});
export type QueueItem = z.infer<typeof QueueItem>;

const Window = z.object({ day: z.int().min(0), week: z.int().min(0) });

export const QUEUE_HOLD_REASONS = [
  'below_threshold',
  'company_cooldown',
  'company_diversity',
  'no_lane',
] as const;

export const QUEUE_SKIP_REASONS = [
  'not_interested',
  'wrong_level',
  'wrong_location',
  'pay_too_low',
  'company',
  'already_applied',
  'other',
] as const;
export type QueueSkipReason = (typeof QUEUE_SKIP_REASONS)[number];

const profileOwner: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'profile',
  idParam: 'profileId',
};
const matchOwner: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'match',
  idParam: 'matchId',
};

export const queueList = defineContract({
  id: 'queue.list',
  method: 'GET',
  path: '/v1/profiles/:profileId/queue',
  params: strict({ profileId: Id }),
  query: strict({ limit: z.coerce.number().int().min(1).max(100).optional() }),
  response: z.object({
    items: z.array(QueueItem),
    /** Applications this profile may still start, after the per-user hard ceilings. */
    remaining: Window,
    held: z.array(z.object({ matchId: Id, reason: z.enum(QUEUE_HOLD_REASONS) })),
  }),
  auth: withMobile(profileOwner),
});

export const queueAccept = defineContract({
  id: 'queue.accept',
  method: 'POST',
  path: '/v1/queue/:matchId/accept',
  params: strict({ matchId: Id }),
  response: z.object({
    applicationId: Id,
    lane: LaneSchema,
    /** False when this match was already accepted (the call is idempotent). */
    created: z.boolean(),
    remaining: Window,
  }),
  auth: withMobile(matchOwner),
});

export const queueSkip = defineContract({
  id: 'queue.skip',
  method: 'POST',
  path: '/v1/queue/:matchId/skip',
  params: strict({ matchId: Id }),
  body: strict({ reason: z.enum(QUEUE_SKIP_REASONS) }),
  response: z.object({ matchId: Id, skipped: z.literal(true) }),
  auth: withMobile(matchOwner),
});
