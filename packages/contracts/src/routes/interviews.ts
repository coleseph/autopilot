import { z } from 'zod';
import { PrepStageSchema } from '../applications';
import { Id, Page, PageQuery, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Interview action queue (T-506). Items come from interview-request emails (T-504): a verified
 * scheduling link and a reply-by time, never email text. The link is present only when the sender
 * passed authentication; otherwise `senderVerified` is false and the user is sent to the email.
 */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };
const OWNER: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'interview_item',
  idParam: 'itemId',
};

export const INTERVIEW_KIND_IDS = [
  'recruiter_screen',
  'hiring_manager',
  'technical',
  'onsite',
  'one_way_video',
  'ai_interviewer',
  'online_assessment',
  'take_home',
  'coding',
  'system_design',
  'case',
  'panel',
] as const;
export const InterviewKind = z.enum(INTERVIEW_KIND_IDS);
export type InterviewKind = z.infer<typeof InterviewKind>;

export const InterviewItem = z.object({
  id: Id,
  applicationId: Id.nullable(),
  schedulingUrl: z.url({ protocol: /^https$/ }).nullable(),
  provider: z.enum(['calendly', 'goodtime', 'greenhouse', 'other']).nullable(),
  senderVerified: z.boolean(),
  replyBy: z.iso.datetime().nullable(),
  scheduledAt: z.iso.datetime().nullable(),
  thankYouSentAt: z.iso.datetime().nullable(),
  status: z.enum(['to_schedule', 'scheduled', 'done', 'dismissed']),
  createdAt: z.iso.datetime(),
  /** The person's IANA zone (T-847): a reply-by day ends at its last second there. Null means UTC. */
  timeZone: z.string().max(64).nullable(),
  /** When the employer cancelled the calendar event (T-847). Absent or null: not cancelled. */
  cancelledAt: z.iso.datetime().nullable().optional(),
  /** The kind of interview (T-845) and who set it: the suggestion from the invitation, or the person. */
  kind: InterviewKind.nullable().optional(),
  kindSource: z.enum(['suggested', 'chosen']).nullable().optional(),
  /** What the invitation's calendar part said: place, link, format, people. Null: none came. */
  invitation: z
    .object({
      endsAt: z.iso.datetime().nullable(),
      timeZone: z.string().max(64).nullable(),
      location: z.string().max(200).nullable(),
      meetingUrl: z.url({ protocol: /^https$/ }).nullable(),
      format: z.enum(['video', 'phone', 'onsite']).nullable(),
      interviewers: z.array(z.string().max(80)).max(5),
    })
    .nullable()
    .optional(),
});
export type InterviewItem = z.infer<typeof InterviewItem>;

const Done = z.object({ itemId: Id, status: InterviewItem.shape.status });
const Params = strict({ itemId: Id });

export const interviewsList = defineContract({
  id: 'interviews.list',
  method: 'GET',
  path: '/v1/interviews',
  query: PageQuery,
  response: Page(InterviewItem),
  auth: withMobile(AUTH_WEB),
});

export const interviewsSchedule = defineContract({
  id: 'interviews.schedule',
  method: 'POST',
  path: '/v1/interviews/:itemId/schedule',
  params: Params,
  body: strict({ scheduledAt: z.iso.datetime() }),
  response: Done,
  auth: withMobile(OWNER),
});

/** T-847 AC 1: the person says which application an interview is for; its prep pack starts. */
export const interviewsLink = defineContract({
  id: 'interviews.link',
  method: 'POST',
  path: '/v1/interviews/:itemId/link',
  params: Params,
  body: strict({ applicationId: Id }),
  response: Done,
  auth: withMobile(OWNER),
});

export const interviewsKind = defineContract({
  id: 'interviews.kind',
  method: 'POST',
  path: '/v1/interviews/:itemId/kind',
  params: Params,
  body: strict({ kind: InterviewKind }),
  response: Done,
  auth: withMobile(OWNER),
});

export const interviewsThankYou = defineContract({
  id: 'interviews.thankYou',
  method: 'POST',
  path: '/v1/interviews/:itemId/thank-you',
  params: Params,
  response: Done,
  auth: withMobile(OWNER),
});

export const interviewsDismiss = defineContract({
  id: 'interviews.dismiss',
  method: 'POST',
  path: '/v1/interviews/:itemId/dismiss',
  params: Params,
  response: Done,
  auth: withMobile(OWNER),
});

/*
 * Interview prep pack (T-601 design §9). Built by the general worker from the posting and the
 * user's verified facts; every story cites facts and every brief claim cites a source. The pack
 * itself is read-only content: nothing in it can trigger an action.
 */
const STORY_OWNER: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'story',
  idParam: 'storyId',
};

const Competency = z.string().max(40);

export const PrepStory = z.object({
  id: Id,
  title: z.string(),
  competencies: z.array(Competency),
  situation: z.string().nullable(),
  task: z.string().nullable(),
  action: z.string(),
  result: z.string().nullable(),
  factIds: z.array(Id),
  /** The cited facts' own text, for the citation chips (the user's data, from their bank). */
  facts: z.array(z.object({ id: Id, text: z.string() })),
  /** The user changed the text: shown as "Your words", without citation chips. */
  edited: z.boolean(),
});
export type PrepStory = z.infer<typeof PrepStory>;

export const PrepGap = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('requirement_unmet'), requirementId: Id, term: z.string() }),
  z.object({ kind: z.literal('question_unanswered'), questionId: Id }),
  z.object({ kind: z.literal('no_result'), storyId: Id }),
  z.object({ kind: z.literal('no_citable_facts') }),
]);

export const PrepPack = z.object({
  itemId: Id,
  applicationId: Id.nullable(),
  /** `none`: not built yet; `needs_link`: the item has no application, so no pack can be built. */
  status: z.enum(['none', 'needs_link', 'building', 'ready', 'partial', 'failed']),
  stage: PrepStageSchema,
  questions: z.array(
    z.object({
      id: Id,
      text: z.string(),
      kind: z.enum(['behavioral', 'role', 'motivation']),
      competencies: z.array(Competency),
      storyIds: z.array(Id),
    }),
  ),
  asks: z.array(z.object({ key: z.string(), text: z.string() })),
  gaps: z.array(PrepGap),
  stories: z.array(PrepStory),
  storiesOutcome: z.enum(['ok', 'no_facts', 'declined', 'over_budget', 'failed']).nullable(),
  brief: z.object({
    status: z.enum(['ready', 'thin', 'unavailable']).nullable(),
    claims: z.array(
      z.object({
        text: z.string(),
        sourceIds: z.array(z.string()),
        topic: z.enum(['product', 'team', 'stack', 'mission', 'hiring', 'other']),
      }),
    ),
    sources: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(['posting', 'company']),
        title: z.string().nullable(),
        url: z.url({ protocol: /^https$/ }).nullable(),
      }),
    ),
  }),
  updatedAt: z.iso.datetime().nullable(),
});
export type PrepPack = z.infer<typeof PrepPack>;

export const interviewsPrepPack = defineContract({
  id: 'interviews.prepPack',
  method: 'GET',
  path: '/v1/interviews/:itemId/prep-pack',
  params: Params,
  response: PrepPack,
  auth: withMobile(OWNER),
});

/** Rebuilds the pack for a stage (3 per item per day). Stories the user edited are kept. */
export const interviewsPrepPackRegenerate = defineContract({
  id: 'interviews.prepPackRegenerate',
  method: 'POST',
  path: '/v1/interviews/:itemId/prep-pack',
  params: Params,
  body: strict({ stage: PrepStageSchema }),
  response: z.object({ itemId: Id, status: z.literal('building') }),
  auth: withMobile(OWNER),
});

const StoryParams = strict({ storyId: Id });
const StoryText = z.string().trim().min(1).max(1_000);

export const storiesEdit = defineContract({
  id: 'stories.edit',
  method: 'PATCH',
  path: '/v1/stories/:storyId',
  params: StoryParams,
  body: strict({
    title: z.string().trim().min(3).max(80).optional(),
    situation: StoryText.nullable().optional(),
    task: StoryText.nullable().optional(),
    action: StoryText.optional(),
    result: StoryText.nullable().optional(),
  }).refine((b) => Object.keys(b).length > 0, { error: 'nothing to change' }),
  response: PrepStory,
  auth: withMobile(STORY_OWNER),
});

export const storiesHide = defineContract({
  id: 'stories.hide',
  method: 'POST',
  path: '/v1/stories/:storyId/hide',
  params: StoryParams,
  response: z.object({ storyId: Id, hidden: z.literal(true) }),
  auth: withMobile(STORY_OWNER),
});
