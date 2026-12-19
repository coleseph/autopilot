import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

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
});
export type InterviewItem = z.infer<typeof InterviewItem>;

const Done = z.object({ itemId: Id, status: InterviewItem.shape.status });
const Params = strict({ itemId: Id });

export const interviewsList = defineContract({
  id: 'interviews.list',
  method: 'GET',
  path: '/v1/interviews',
  response: z.object({ items: z.array(InterviewItem) }),
  auth: AUTH_WEB,
});

export const interviewsSchedule = defineContract({
  id: 'interviews.schedule',
  method: 'POST',
  path: '/v1/interviews/:itemId/schedule',
  params: Params,
  body: strict({ scheduledAt: z.iso.datetime() }),
  response: Done,
  auth: OWNER,
});

export const interviewsThankYou = defineContract({
  id: 'interviews.thankYou',
  method: 'POST',
  path: '/v1/interviews/:itemId/thank-you',
  params: Params,
  response: Done,
  auth: OWNER,
});

export const interviewsDismiss = defineContract({
  id: 'interviews.dismiss',
  method: 'POST',
  path: '/v1/interviews/:itemId/dismiss',
  params: Params,
  response: Done,
  auth: OWNER,
});
