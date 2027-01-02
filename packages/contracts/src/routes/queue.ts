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

/**
 * T-821: whether the application form of a posting has been read. `reading`: the crawl is still
 * fetching it, so no application can start yet. `on_page`: there is no stored form and the person
 * applies on the employer's page. `gone`: the posting stopped answering and may have closed.
 */
export const POSTING_FORM_STATES = ['ready', 'reading', 'on_page', 'gone'] as const;
export type PostingFormState = (typeof POSTING_FORM_STATES)[number];
export const WORK_STYLES = ['onsite', 'hybrid', 'remote'] as const;
export type WorkStyle = (typeof WORK_STYLES)[number];

/**
 * T-852: what a person decides from, shown on every card before anything else. Each is null when
 * the posting does not say. `workType` (Full time, Part time, Contract, Internship, Temporary) is
 * what the posting states, else what its title says (T-830).
 */
const cardFacts = {
  location: z.string().nullable(),
  workStyle: z.enum(WORK_STYLES).nullable(),
  pay: z
    .object({
      min: z.number().nullable(),
      max: z.number().nullable(),
      currency: z.string().nullable(),
      period: z.enum(['year', 'month', 'hour']).nullable(),
      /** T-830: the figures as the posting wrote them, for an hourly or monthly job; min and max are yearly. */
      original: z.object({ min: z.number(), max: z.number() }).nullish(),
    })
    .nullable(),
  workType: z.string().nullable(),
  /** The posting on the company's or job board's own site; http(s) only. */
  url: z.url({ protocol: /^https?$/ }).nullable(),
  /** One sentence on why it fits, and the biggest gap, from the measures that could be computed. */
  reason: z.string().nullable(),
  gap: z.string().nullable(),
  savedAt: z.iso.datetime().nullable(),
  /** False for a job on a page somebody added that we have not confirmed belongs to the company. */
  companyConfirmed: z.boolean(),
};

/**
 * T-962 AC 3: how a job gets sent, read now from lane policy v2 for this person and hiring system.
 * The four sentences: sent for you; I fill it in, you press Submit; I fill in each step on the
 * employer's site, you send it (it may ask for an account); I cannot fill in this site.
 */
export const SEND_HOW = ['send_for_you', 'fill_you_submit', 'fill_steps', 'cannot_fill'] as const;
export type SendHow = (typeof SEND_HOW)[number];

export const QueueItem = z.object({
  matchId: Id,
  jobId: Id,
  title: z.string(),
  company: z.string().nullable(),
  ...cardFacts,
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
  sendHow: z.enum(SEND_HOW),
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
  /** T-821: accept answers 409 `form_being_read` or `posting_gone` unless `ready` or `on_page`. */
  formState: z.enum(POSTING_FORM_STATES),
});
export type QueueItem = z.infer<typeof QueueItem>;

/** T-852: a job the person kept, or skipped within the last 30 days. */
export const ShelfItem = z.object({
  matchId: Id,
  jobId: Id,
  title: z.string(),
  company: z.string().nullable(),
  ...cardFacts,
  /** Null when the job no longer fits the profile's hard filters. */
  fit: z.number().nullable(),
  ageDays: z.int().min(0).nullable(),
  skippedAt: z.iso.datetime().nullable(),
});
export type ShelfItem = z.infer<typeof ShelfItem>;

export const SHELF_KINDS = ['saved', 'skipped'] as const;
export type ShelfKind = (typeof SHELF_KINDS)[number];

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

export const queueShelf = defineContract({
  id: 'queue.shelf',
  method: 'GET',
  path: '/v1/profiles/:profileId/queue/shelf',
  params: strict({ profileId: Id }),
  query: strict({ kind: z.enum(SHELF_KINDS) }),
  response: z.object({ items: z.array(ShelfItem) }),
  auth: withMobile(profileOwner),
});

export const queueSave = defineContract({
  id: 'queue.save',
  method: 'POST',
  path: '/v1/queue/:matchId/save',
  params: strict({ matchId: Id }),
  body: strict({ saved: z.boolean() }),
  response: z.object({ matchId: Id, saved: z.boolean() }),
  auth: withMobile(matchOwner),
});

export const queueUnskip = defineContract({
  id: 'queue.unskip',
  method: 'POST',
  path: '/v1/queue/:matchId/unskip',
  params: strict({ matchId: Id }),
  response: z.object({ matchId: Id, restored: z.literal(true) }),
  auth: withMobile(matchOwner),
});
