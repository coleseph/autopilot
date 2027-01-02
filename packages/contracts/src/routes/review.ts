import { z } from 'zod';
import { ApplicationStateSchema, SkipReasonSchema } from '../applications';
import { Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Review and approve screen data (T-412, docs/plan/07_UX_SPEC.md section 3). Mirrors the core
 * provenance types so the web app can re-run the validator on an edit. Sensitive (S3) answers are
 * returned without a value: the screen never shows them and this route never sends them.
 */
const applicationOwner: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'application',
  idParam: 'applicationId',
};

const Ref = z.string().min(1).max(64);
const Claim = z.object({ text: z.string().max(2000), factIds: z.array(Ref).max(50) });

/** What a section or fact really is (T-844); absent means a job. */
const EvidenceKind = z.enum(['role', 'project', 'education', 'volunteer']).optional();

const Section = z.object({
  roleId: Ref,
  header: z.object({
    title: z.string().max(300),
    employer: z.string().max(300).nullable(),
    startDate: z.string().max(10).nullable(),
    endDate: z.string().max(10).nullable(),
    isCurrent: z.boolean(),
    kind: EvidenceKind,
  }),
  bullets: z.array(Claim).max(30),
});

export const ReviewResume = z.object({
  summary: Claim.nullish(),
  sections: z.array(Section).max(30),
  skills: z.array(z.string().max(100)).max(100),
});

export const ReviewAnswerSource = z.enum(['bank', 'pack', 'derived', 'composed', 'needs_you']);

export const ApplicationReview = z.object({
  applicationId: Id,
  /** The application's state (T-708): the screen offers approve only in `awaiting_review`. */
  state: ApplicationStateSchema,
  /** The draft version an edit or an approval names (T-708): it covers exactly what the user saw. */
  draftVersion: z.number().int().positive(),
  /**
   * Why the lane policy placed the application where it is (T-956 D1): its reason codes, for the
   * screen to say in plain words. Empty when nothing was stored; defaults for older servers.
   */
  placementReasons: z.array(z.string().max(64)).max(32).default([]),
  /**
   * T-998 AC 9: this job is at (or may be at) the employer the person excluded. Read now, not from
   * the stored placement, so an answer changed since the draft still counts. Approving it by hand
   * needs `confirmEmployer` on the approve call.
   */
  atExcludedEmployer: z.boolean().default(false),
  /**
   * T-1014: the person's plain address when the form gets another one. It goes on the form only if
   * that one is refused, so the approval covers both and the page says so.
   */
  secondAddress: z.string().max(320).nullable().default(null),
  posting: z.object({
    title: z.string(),
    company: z.string(),
    requirements: z.array(z.string()),
  }),
  /**
   * Set for a job an employer wrote in the app (T-969): the screen offers Send in place of Approve.
   * `certifications` are the statements of the form that certify the application, in full, for the
   * screen to show beside Send. Absent from older servers.
   */
  inApp: z
    .object({
      /** Null while the job has no form to send to; `applications.send` needs it. */
      formVersionId: Id.nullable(),
      /** The company is verified, and the job is listed and not past its closing day. */
      takingApplications: z.boolean(),
      certifications: z.array(z.string()),
    })
    .nullable()
    .optional(),
  resume: ReviewResume,
  coverLetter: z
    .object({
      text: z.string().max(10000),
      factIds: z.array(Ref).max(50),
      firstApprovalPending: z.boolean(),
    })
    .nullable(),
  /**
   * T-982: the job's saved form was read and has no place for a cover letter, so none was written.
   * False when a letter was written, when it failed, and when no form is known.
   */
  noCoverPlace: z.boolean().default(false),
  /** What the provenance validator needs to re-check an edit. */
  context: z.object({
    facts: z.array(
      z.object({
        id: Ref,
        itemId: Ref,
        text: z.string(),
        metricValue: z.number().nullable(),
        tools: z.array(z.string()),
        kind: EvidenceKind,
      }),
    ),
    roles: z.array(
      z.object({
        id: Ref,
        title: z.string(),
        employer: z.string().nullable(),
        startDate: z.string().nullable(),
        endDate: z.string().nullable(),
        isCurrent: z.boolean(),
        kind: EvidenceKind,
      }),
    ),
    userSkills: z.array(z.string()),
    postingTerms: z.array(z.string()),
    bannedPhrases: z.array(z.string()),
    voice: z
      .object({
        avoidEmDash: z.boolean(),
        avoidExclamation: z.boolean(),
        avoidFirstPerson: z.boolean(),
      })
      .nullable(),
  }),
  answers: z.array(
    z.object({
      fieldLabel: z.string(),
      source: ReviewAnswerSource,
      /** Null while the answer needs the user, and always null when `sensitive`. */
      value: z.string().nullable(),
      sensitive: z.boolean(),
      factIds: z.array(Ref),
    }),
  ),
});
export type ApplicationReview = z.infer<typeof ApplicationReview>;

export const applicationsReview = defineContract({
  id: 'applications.review',
  method: 'GET',
  path: '/v1/applications/:applicationId/review',
  params: strict({ applicationId: Id }),
  response: ApplicationReview,
  auth: withMobile(applicationOwner),
  // T-1014: the person's address for replies is sealed with their key, and KMS is I/O.
  externalIo: true,
});

/**
 * Review actions (T-708, docs/design/T-708.md section 5). Each runs in one user transaction. A
 * `clientKey` is one random UUID per user intent: a repeat with the same key answers the stored
 * result and writes nothing; the same key on another action answers 409 `client_key_reused`.
 * Refusals are 409 with a stable detail code (`state`, `draft_changed`, `needs_you_open`,
 * `cover_template_pending`, `no_cover_letter`, `client_key_reused`); a failed provenance check is
 * 400 `invalid_request` whose details are `{ path, code, span }` per issue, never the text.
 */
const ClientKey = z.uuid();

export const ReviewDraftSaved = z.object({
  version: z.number().int().positive(),
  state: ApplicationStateSchema,
});

export type ReviewDraftSaved = z.infer<typeof ReviewDraftSaved>;

export const applicationsReviewEdit = defineContract({
  id: 'applications.reviewEdit',
  method: 'PUT',
  path: '/v1/applications/:applicationId/review/draft',
  params: strict({ applicationId: Id }),
  body: strict({
    clientKey: ClientKey,
    baseVersion: z.number().int().positive(),
    resume: ReviewResume,
    coverLetter: z
      .object({ text: z.string().min(1).max(10000), factIds: z.array(Ref).max(50) })
      .optional(),
  }),
  response: ReviewDraftSaved,
  auth: withMobile(applicationOwner),
});

export const applicationsReviewApproveCover = defineContract({
  id: 'applications.reviewApproveCover',
  method: 'POST',
  path: '/v1/applications/:applicationId/review/approve-cover',
  params: strict({ applicationId: Id }),
  body: strict({}),
  response: z.object({ firstApprovalPending: z.literal(false) }),
  auth: withMobile(applicationOwner),
});

export const applicationsReviewApprove = defineContract({
  id: 'applications.reviewApprove',
  method: 'POST',
  path: '/v1/applications/:applicationId/review/approve',
  params: strict({ applicationId: Id }),
  body: strict({
    clientKey: ClientKey,
    draftVersion: z.number().int().positive(),
    /**
     * T-745: the one press. True also approves the letter as this profile's template, in the same
     * transaction, when that approval is still open. It never touches automatic sending (T-955).
     */
    approveCoverTemplate: z.boolean().optional(),
    /**
     * T-998 AC 9: the person saw the warning that this job is at (or may be at) the employer they
     * excluded, and approves it by hand anyway. Without it that approval is 409 `employer_confirm_needed`.
     * Automatic sending stays refused.
     */
    confirmEmployer: z.boolean().optional(),
  }),
  response: z.object({ state: z.literal('approved'), approvedAt: z.iso.datetime() }),
  auth: withMobile(applicationOwner),
});

/**
 * Press Send in our app (T-1011, ADR-0042). The view says whether a press is offered for this
 * application now, and shows what a press would cover: the draft version, the statements to certify
 * word for word, and `viewHash`, which names exactly that screen. The press sends the hash back;
 * when anything on the screen changed in between, it is refused with `view_changed` and nothing is
 * stored. A statement is agreed to only by `agreed: true` from the person for its own key and
 * hash; the server never fills one in. Refusals of the press are 409 with a stable code: the
 * `SendPressRefusal` values, `view_changed`, `statement_not_agreed`, `already_sent`, and the codes
 * of `applications.reviewApprove`.
 */
export const SendPressRefusal = z.enum([
  'invalid',
  'not_in_review',
  'system_not_covered',
  'sending_stopped',
  'route_closed',
  'terms',
  'form_not_ready',
  'answers_open',
  'employer_confirm_needed',
  'needs_own_browser',
]);
export type SendPressRefusal = z.infer<typeof SendPressRefusal>;

const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

export const SendStatement = z.object({
  /** Names the statement on this form; not shown. */
  key: Sha256Hex,
  /** The employer's words, exactly as the form has them. */
  text: z.string().max(3000),
  options: z.array(z.string().max(500)).max(20),
  hash: Sha256Hex,
});
export type SendStatement = z.infer<typeof SendStatement>;

export const SendView = z.object({
  offered: z.boolean(),
  /** Why Send is not offered; null when it is. Never a label or a value. */
  refusal: SendPressRefusal.nullable(),
  draftVersion: z.number().int().positive().nullable(),
  statements: z.array(SendStatement).max(20),
  /** null when Send is not offered. */
  viewHash: Sha256Hex.nullable(),
  /** The press that stands for this application, if the person has pressed. */
  press: z
    .object({ status: z.enum(['pending', 'consumed']), pressedAt: z.iso.datetime() })
    .nullable(),
});
export type SendView = z.infer<typeof SendView>;

export const applicationsPressOffer = defineContract({
  id: 'applications.pressOffer',
  method: 'GET',
  path: '/v1/applications/:applicationId/send',
  params: strict({ applicationId: Id }),
  response: SendView,
  auth: withMobile(applicationOwner),
});

export const applicationsSendPress = defineContract({
  id: 'applications.sendPress',
  method: 'POST',
  path: '/v1/applications/:applicationId/send',
  params: strict({ applicationId: Id }),
  body: strict({
    clientKey: ClientKey,
    draftVersion: z.number().int().positive(),
    viewHash: Sha256Hex,
    /** One entry per statement on the screen, each agreed to by the person. Never defaulted. */
    statements: z
      .array(strict({ key: Sha256Hex, hash: Sha256Hex, agreed: z.literal(true) }))
      .max(20),
    approveCoverTemplate: z.boolean().optional(),
  }),
  response: z.object({ state: z.literal('approved'), pressedAt: z.iso.datetime() }),
  auth: withMobile(applicationOwner),
});

export const applicationsReviewSkip = defineContract({
  id: 'applications.reviewSkip',
  method: 'POST',
  path: '/v1/applications/:applicationId/review/skip',
  params: strict({ applicationId: Id }),
  body: strict({ clientKey: ClientKey, reason: SkipReasonSchema }),
  response: z.object({ state: z.literal('skipped') }),
  auth: withMobile(applicationOwner),
});

/**
 * T-1021: "I sent it myself". From the application page and the copy sheet, on web and phone. The
 * answer says `submitted`; the record shows it as "sent, you told me" and never as confirmed by the
 * site. Refused (409 `conflict`, detail `{ path: "state", code }`) while the application is being sent,
 * and while a question that a running step waits for is still open. Undo is `applications.undo_submit`.
 */
export const applicationsMarkSent = defineContract({
  id: 'applications.markSent',
  method: 'POST',
  path: '/v1/applications/:applicationId/mark-sent',
  params: strict({ applicationId: Id }),
  response: z.object({ state: z.literal('submitted') }),
  auth: withMobile(applicationOwner),
  // The person's key is fetched first and the service opens its own transaction: without this the
  // route's transaction is already open and every request ends in a nested-transaction error.
  externalIo: true,
});

/** Largest rendered resume the API returns (the renderer refuses above this, T-704 part 2). */
export const MAX_RENDERED_RESUME_BYTES = 2 * 1024 * 1024;

export const ResumeFormat = z.enum(['pdf', 'docx']);
export type ResumeFormat = z.infer<typeof ResumeFormat>;

/**
 * The tailored resume as a file (T-704 part 2, docs/design/T-704.md section 7). The API renders
 * the stored draft with the owner's header on first request, seals it under the user's DEK and
 * records an artifact; equal draft and header answer the same file. Another user's application is
 * 404. A draft that breaks the render bounds is 409 `conflict` with detail `{ path: "resume", code }`.
 */
export const applicationsResumeFile = defineContract({
  id: 'applications.resumeFile',
  method: 'GET',
  path: '/v1/applications/:applicationId/review/resume',
  params: strict({ applicationId: Id }),
  query: strict({ format: ResumeFormat }),
  response: z.object({
    filename: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(127),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    size: z.number().int().positive().max(MAX_RENDERED_RESUME_BYTES),
    contentBase64: z.base64(),
  }),
  auth: withMobile(applicationOwner),
  externalIo: true,
  rateLimit: 'render',
});
