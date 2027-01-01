import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/**
 * The candidate's side of an application to a job an employer wrote in the app (T-969 part 4,
 * docs/design/T-969.md D5 and section 7): send it with one press, see what the employer received and
 * when they opened it, and take it back. An application on another system answers 409 `not_in_app`.
 * Web only until the phone has its screens (part 4c).
 */
const applicationOwner: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'application',
  idParam: 'applicationId',
};
const params = strict({ applicationId: Id });

/**
 * Approves and sends in one transaction, as the signed-in person. `draftVersion` and `formVersionId`
 * name what was on the screen; anything newer refuses. A repeat with the same `clientKey` answers the
 * first send. Refusals are 409 with a stable detail code (`state`, `draft_changed`, `form_changed`,
 * `needs_you_open`, `cover_template_pending`, `employer_confirm_needed`, `job_not_listed`, `org_not_verified`, `not_in_app` and
 * others); nothing is kept then and the application stays in review.
 */
export const applicationsSend = defineContract({
  id: 'applications.send',
  method: 'POST',
  path: '/v1/applications/:applicationId/review/send',
  params,
  body: strict({
    clientKey: z.uuid(),
    draftVersion: z.number().int().positive(),
    formVersionId: Id,
    /** As in `applications.reviewApprove`: the same press approves the letter as the template. */
    approveCoverTemplate: z.boolean().optional(),
    /** As in `applications.reviewApprove` (T-998 AC 9): needed when this may be the current employer. */
    confirmEmployer: z.boolean().optional(),
  }),
  response: z.object({ state: z.literal('submitted'), sentAt: z.iso.datetime() }),
  auth: applicationOwner,
  externalIo: true,
  rateLimit: 'render',
});

export const ApplicationReceiptView = z.object({
  orgName: z.string(),
  jobTitle: z.string(),
  sentAt: z.iso.datetime(),
  /** Who pressed Send: the person, or automatic sending under their approval. */
  sentBy: z.enum(['you', 'automatic']),
  /** The labels of the answers and the names of the files the employer received. Never a value. */
  sharedFields: z.array(z.string()),
  /** The days (UTC) a person at the company opened it. Never who. */
  openedOn: z.array(z.iso.date()),
  /** Set once the person took it back; the company cannot open it any more. */
  withdrawnAt: z.iso.datetime().nullable(),
});
export type ApplicationReceiptView = z.infer<typeof ApplicationReceiptView>;

/** 404 when this application was not sent in the app. */
export const applicationsReceipt = defineContract({
  id: 'applications.receipt',
  method: 'GET',
  path: '/v1/applications/:applicationId/receipt',
  params,
  response: ApplicationReceiptView,
  auth: applicationOwner,
});

/** Closes the employer's copy and the application, together. Asking again answers the same. */
export const applicationsWithdraw = defineContract({
  id: 'applications.withdraw',
  method: 'POST',
  path: '/v1/applications/:applicationId/withdraw',
  params,
  body: strict({}),
  response: z.object({ state: z.literal('withdrawn'), withdrawnAt: z.iso.datetime() }),
  auth: applicationOwner,
});

export const inAppSendRoutes = {
  'applications.send': applicationsSend,
  'applications.receipt': applicationsReceipt,
  'applications.withdraw': applicationsWithdraw,
} as const;
