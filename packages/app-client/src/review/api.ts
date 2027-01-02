/**
 * Calls for the review and approve screen (T-412, T-708), moved from apps/web/src/review (T-905).
 * Each decision carries one client key, so a retry of the same tap is the same decision. Refusals the
 * user can act on come back as values (ReviewOutcome); a failure with no answer the user can act on
 * stays the call's own failure, so a phone can tell a write that got no response (T-912 D7).
 */
import {
  ApiError,
  applicationsReview,
  applicationsReviewApprove,
  applicationsReviewApproveCover,
  applicationsReviewEdit,
  applicationsReviewSkip,
  applicationsResumeFile,
  callRoute,
  SkipReasonSchema,
  type ClientOptions,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import type { ReviewData } from './view.js';

/** A refused line: its path, a code and an offset span, never the text (T-708 section 5). */
export interface RefusedIssue {
  readonly path: string;
  readonly code: string;
  readonly span?: { readonly start: number; readonly end: number };
}

/** What a decision came to. Failures the user can act on are values; anything else is `unavailable`. */
export type ReviewOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly kind:
        | 'draft_changed'
        | 'cover_template_pending'
        | 'no_cover_letter'
        | 'state'
        | 'client_key_reused'
        | 'send_in_app'
        | 'employer_confirm_needed'
        | 'unavailable';
    }
  | { readonly ok: false; readonly kind: 'needs_you_open'; readonly items: readonly string[] }
  | { readonly ok: false; readonly kind: 'edit_refused'; readonly issues: readonly RefusedIssue[] };

export const OK: ReviewOutcome = { ok: true };

export type ResumeFormat = 'pdf' | 'docx';

/** The rendered resume as the API returns it; the bytes are never stored by the app. */
export interface ResumeFile {
  readonly filename: string;
  readonly mimeType: string;
  readonly sha256: string;
  readonly size: number;
  readonly contentBase64: string;
}

/** `render_refused` is the API's 409 (the draft breaks a render bound), `busy` its 429. */
export type ResumeFileOutcome =
  | { readonly ok: true; readonly file: ResumeFile }
  | {
      readonly ok: false;
      readonly kind: 'render_refused' | 'busy' | 'not_found' | 'unavailable';
    };

/** Maps an API refusal to what the screen can say; anything else is "unavailable". */
export function outcomeOf(err: unknown): ReviewOutcome {
  if (!(err instanceof ApiError)) return { ok: false, kind: 'unavailable' };
  const { code, details = [] } = err.body.error;
  const first = details[0]?.code;
  if (code === 'invalid_request' && details.length > 0) {
    const issues: RefusedIssue[] = details.map((d) => ({
      path: d.path,
      code: d.code,
      ...(d.span ? { span: d.span } : {}),
    }));
    return { ok: false, kind: 'edit_refused', issues };
  }
  if (code !== 'conflict') return { ok: false, kind: 'unavailable' };
  if (first === 'needs_you_open')
    return { ok: false, kind: 'needs_you_open', items: details.map((d) => d.path) };
  if (
    first === 'draft_changed' ||
    first === 'cover_template_pending' ||
    first === 'no_cover_letter' ||
    first === 'client_key_reused' ||
    first === 'send_in_app' ||
    first === 'employer_confirm_needed'
  )
    return { ok: false, kind: first };
  return { ok: false, kind: 'state' };
}

/** Maps an API failure of the resume download to what the screen can say. */
export function resumeOutcomeOf(err: unknown): ResumeFileOutcome {
  if (!(err instanceof ApiError)) return { ok: false, kind: 'unavailable' };
  switch (err.body.error.code) {
    case 'conflict':
      return { ok: false, kind: 'render_refused' };
    case 'rate_limited':
      return { ok: false, kind: 'busy' };
    case 'not_found':
      return { ok: false, kind: 'not_found' };
    default:
      return { ok: false, kind: 'unavailable' };
  }
}

/** True when the route answered with a refusal the review screen words itself. */
function isOwnRefusal(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const { code, details = [] } = err.body.error;
  return code === 'conflict' || (code === 'invalid_request' && details.length > 0);
}

/** The screen's data. A missing application is the call's `not_found`. */
export function loadReview(call: Call, applicationId: string): Promise<Outcome<ReviewData>> {
  return call(async (opts) => {
    const r = await callRoute(applicationsReview, { params: { applicationId } }, opts);
    return { ...r, resume: { ...r.resume, summary: r.resume.summary ?? null } };
  });
}

/**
 * Runs one decision. The route's own refusals (409, or a 400 with line details) become values; any
 * other failure (signed out, step-up, no response) stays the call's failure.
 */
function decide(
  call: Call,
  send: (opts: ClientOptions) => Promise<unknown>,
): Promise<Outcome<ReviewOutcome>> {
  return call(async (opts): Promise<ReviewOutcome> => {
    try {
      await send(opts);
      return OK;
    } catch (err) {
      if (isOwnRefusal(err)) return outcomeOf(err);
      throw err;
    }
  });
}

/** Persists an edit the server re-checks; `clientKey` is one uuid per intent, reused on retry. */
export function saveReviewEdit(
  call: Call,
  applicationId: string,
  data: ReviewData,
  clientKey: string,
): Promise<Outcome<ReviewOutcome>> {
  return decide(call, (opts) =>
    callRoute(
      applicationsReviewEdit,
      {
        params: { applicationId },
        body: { clientKey, baseVersion: data.draftVersion ?? 0, resume: data.resume },
      },
      opts,
    ),
  );
}

/** Records the user's approval of the first cover letter for the profile. */
export function approveCoverTemplate(
  call: Call,
  applicationId: string,
): Promise<Outcome<ReviewOutcome>> {
  return decide(call, (opts) =>
    callRoute(applicationsReviewApproveCover, { params: { applicationId }, body: {} }, opts),
  );
}

/** Approves the draft version the user saw: the approval covers exactly what was on screen. */
export function approveReview(
  call: Call,
  applicationId: string,
  draftVersion: number,
  clientKey: string,
  /** T-745: the one press also approves the first letter of the profile as its template. */
  withCoverTemplate = false,
  /** T-998 AC 9: the person saw the warning that this job is at their excluded employer. */
  confirmEmployer = false,
): Promise<Outcome<ReviewOutcome>> {
  return decide(call, (opts) =>
    callRoute(
      applicationsReviewApprove,
      {
        params: { applicationId },
        body: {
          clientKey,
          draftVersion,
          ...(withCoverTemplate ? { approveCoverTemplate: true } : {}),
          ...(confirmEmployer ? { confirmEmployer: true } : {}),
        },
      },
      opts,
    ),
  );
}

/** Skips the application; an unknown reason is sent as `skip_other`. */
export function skipReview(
  call: Call,
  applicationId: string,
  reason: string,
  clientKey: string,
): Promise<Outcome<ReviewOutcome>> {
  const parsed = SkipReasonSchema.safeParse(reason);
  return decide(call, (opts) =>
    callRoute(
      applicationsReviewSkip,
      {
        params: { applicationId },
        body: { clientKey, reason: parsed.success ? parsed.data : 'skip_other' },
      },
      opts,
    ),
  );
}

/** The tailored resume as a PDF or DOCX file (T-704 part 2). Read only; the API audits it. */
export function loadResumeFile(
  call: Call,
  applicationId: string,
  format: ResumeFormat,
): Promise<Outcome<ResumeFileOutcome>> {
  return call(async (opts): Promise<ResumeFileOutcome> => {
    try {
      const file = await callRoute(
        applicationsResumeFile,
        { params: { applicationId }, query: { format } },
        opts,
      );
      return { ok: true, file };
    } catch (err) {
      return resumeOutcomeOf(err);
    }
  });
}
