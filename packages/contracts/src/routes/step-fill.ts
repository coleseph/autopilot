import { z } from 'zod';
import { ApplicationStateSchema } from '../applications';
import { Id, strict } from '../common';
import { PERSON_SENDS_SYSTEMS } from '../person-sends';
import { defineContract, type AuthPolicy } from '../route';
import { PageUrl } from './extension';

/**
 * "We fill a step, the person sends" (T-754 part 3, docs/design/T-754.md section 3, ADR-0040).
 *
 * These routes hand out the person's own stored answers for one visible step of a form on a system
 * where the person sends, and record counts. Nothing a page says comes in: the bodies hold our own
 * answer keys, question keys the server already gave this person, counts, a page kind and the tab's
 * address. No label, option text, field name or value is accepted (the schemas are strict).
 */
const EXTENSION_ONLY: AuthPolicy = { kind: 'authenticated', audiences: ['extension'] };

export const PersonSendsSystemRouteSchema = z.enum(PERSON_SENDS_SYSTEMS);

/** Why nothing is filled. One closed reason; the panel then offers the copy sheet. */
export const STEP_FILL_REFUSALS = [
  /** Not an address of a system and job we fill on: unknown host, look-alike, custom domain, http. */
  'not_a_form',
  /** The system's switch is off for this person, cannot be read, or its terms do not allow filling. */
  'switch_off',
  /** The person has no application for the job this address names. */
  'no_application',
  /** The application is not approved or in manual preparation, or its approval is out of date. */
  'not_ready',
  /** Another copy of this role was already sent. */
  'duplicate_applied',
  /** A visible bot check or block page was met for this application: the person fills it, for good. */
  'check_seen',
  /** The session is over, is not this person's, or is for another tenant or job than this address. */
  'session_ended',
  /** The person has not read the notice that the site may save what is typed before Submit. */
  'notice_unread',
] as const;
export const StepFillRefusalSchema = z.enum(STEP_FILL_REFUSALS);
export type StepFillRefusal = z.infer<typeof StepFillRefusalSchema>;

const refused = z.object({ allowed: z.literal(false), reason: StepFillRefusalSchema });

/** One of our own answer keys (an intent key of the taxonomy, or an account field). */
export const StepAnswerKey = z.string().regex(/^[a-z][a-z0-9_.]{0,79}$/u);
/** A saved-question key (T-956). The server only ever answers keys it holds for this person. */
export const StepQuestionKey = z
  .string()
  .max(300)
  .regex(/^q1:[a-z_]+:/u);

const NoticeVersion = z.string().regex(/^fill-notice-v[0-9]{1,4}$/u);
const count = z.number().int().nonnegative().max(1000);

export const extensionStepFillOpen = defineContract({
  id: 'extension.step_fill_open',
  method: 'POST',
  path: '/v1/extension/step-fill/open',
  body: strict({ url: PageUrl }),
  response: z.discriminatedUnion('allowed', [
    z.object({
      allowed: z.literal(true),
      sessionId: Id,
      applicationId: Id,
      system: PersonSendsSystemRouteSchema,
      /** The tenant and job the session is pinned to; the script checks its own address against them. */
      tenant: z.string().min(1).max(100),
      jobRef: z.string().min(1).max(200),
      notice: z.object({ version: NoticeVersion, seen: z.boolean() }),
      /**
       * The keys of the questions this person has a saved answer to and that may be used at this
       * employer. The browser computes the page's keys, compares there, and asks only for a match.
       */
      savedQuestionKeys: z.array(StepQuestionKey).max(2000),
    }),
    refused,
  ]),
  auth: EXTENSION_ONLY,
});

export const extensionStepFillNotice = defineContract({
  id: 'extension.step_fill_notice',
  method: 'POST',
  path: '/v1/extension/step-fill/notice',
  body: strict({ system: PersonSendsSystemRouteSchema, version: NoticeVersion }),
  response: z.object({ seen: z.literal(true) }),
  auth: EXTENSION_ONLY,
});

/** The person gave or took away the site's permission in the browser, as the extension reports it. */
export const extensionStepFillPermission = defineContract({
  id: 'extension.step_fill_permission',
  method: 'POST',
  path: '/v1/extension/step-fill/permission',
  body: strict({ system: PersonSendsSystemRouteSchema, granted: z.boolean() }),
  response: z.object({ recorded: z.literal(true) }),
  auth: EXTENSION_ONLY,
});

const StepValue = z.union([z.string().max(10_000), z.array(z.string().max(1000)).max(100)]);

export const extensionStepFillValues = defineContract({
  id: 'extension.step_fill_values',
  method: 'POST',
  path: '/v1/extension/step-fill/values',
  body: strict({
    sessionId: Id,
    /** The tab's address now. Every check of `open` runs again against it. */
    url: PageUrl,
    answerKeys: z.array(StepAnswerKey).max(300),
    questionKeys: z.array(StepQuestionKey).max(300),
  }),
  /**
   * The person's own answers going into their own form: sent `Cache-Control: no-store`, never
   * logged or persisted by the extension. A sensitive key, a key of a never-fill class and a key we
   * do not hold are left out and named in `withheld` by key only.
   */
  response: z.discriminatedUnion('allowed', [
    z.object({
      allowed: z.literal(true),
      answers: z.array(z.object({ key: StepAnswerKey, value: StepValue })).max(300),
      questions: z
        .array(z.object({ key: StepQuestionKey, value: z.string().max(10_000) }))
        .max(300),
      withheld: z
        .array(
          z.object({
            key: z.string().max(300),
            why: z.enum(['sensitive', 'never_filled', 'no_answer']),
          }),
        )
        .max(600),
    }),
    refused,
  ]),
  auth: EXTENSION_ONLY,
});

export const extensionStepFillResult = defineContract({
  id: 'extension.step_fill_result',
  method: 'POST',
  path: '/v1/extension/step-fill/result',
  body: strict({
    sessionId: Id,
    filled: count,
    hadValue: count,
    yours: count,
    neverFilled: count,
    /** Keys of sensitive answers that were filled. Each must be on the one reviewed list (D10). */
    s3Keys: z.array(StepAnswerKey).max(20),
  }),
  response: z.object({ stepNo: z.number().int().positive() }),
  auth: EXTENSION_ONLY,
});

/** How a session ends without a confirmation. `check` and `blocked` stop filling for good (D16). */
export const STEP_FILL_ENDINGS = [
  'check',
  'blocked',
  'closed_tab',
  'off_tenant',
  'permission_removed',
  'timeout',
  'stopped',
] as const;

export const extensionStepFillEnded = defineContract({
  id: 'extension.step_fill_ended',
  method: 'POST',
  path: '/v1/extension/step-fill/ended',
  body: strict({ sessionId: Id, reason: z.enum(STEP_FILL_ENDINGS) }),
  response: z.object({ ended: z.boolean() }),
  auth: EXTENSION_ONLY,
});

/**
 * The site's last page (D17). It counts only for an open session with a fill, at the pinned tenant,
 * when the page reported a trusted press of the person's own after our last fill. The page kind is
 * all the watch script says: no address of its own, no title, no text.
 */
export const extensionStepFillConfirmed = defineContract({
  id: 'extension.step_fill_confirmed',
  method: 'POST',
  path: '/v1/extension/step-fill/confirmed',
  body: strict({ sessionId: Id, url: PageUrl, trustedPress: z.boolean() }),
  response: z.object({ state: ApplicationStateSchema, changed: z.boolean() }),
  auth: EXTENSION_ONLY,
  // The person's key is fetched before the transaction that seals what was prepared.
  externalIo: true,
});

/**
 * "Did you send it?" answered yes by the person, when we did not see the site's last page (D17).
 * Recorded as `user_reported`: it blocks a second application and is shown as "sent, you told me".
 * Only for an application on a system where the person sends. "Not yet" and "I don't know" are not
 * sent to the server at all.
 */
export const applicationsReportSent = defineContract({
  id: 'applications.report_sent',
  method: 'POST',
  path: '/v1/applications/:applicationId/report-sent',
  params: strict({ applicationId: Id }),
  body: strict({ sent: z.literal(true) }),
  response: z.object({ state: ApplicationStateSchema, changed: z.boolean() }),
  auth: {
    kind: 'owner',
    audiences: ['web', 'extension'],
    resource: 'application',
    idParam: 'applicationId',
  },
  // The person's key is fetched before the transaction that seals what was prepared.
  externalIo: true,
});

/** Every route of this file by name, spread into the route table (`routes/index.ts`). */
export const stepFillRoutes = {
  'extension.step_fill_open': extensionStepFillOpen,
  'extension.step_fill_notice': extensionStepFillNotice,
  'extension.step_fill_permission': extensionStepFillPermission,
  'extension.step_fill_values': extensionStepFillValues,
  'extension.step_fill_result': extensionStepFillResult,
  'extension.step_fill_ended': extensionStepFillEnded,
  'extension.step_fill_confirmed': extensionStepFillConfirmed,
  'applications.report_sent': applicationsReportSent,
} as const;
