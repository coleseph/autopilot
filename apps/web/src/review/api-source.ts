/**
 * Production review source (T-412, T-708): reads the review data and sends the user's decisions to
 * the API with the visitor's own cookies. Each decision carries one client key, so a retry of the
 * same click is the same decision. Refusals the user can act on come back as values (ReviewOutcome).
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
} from '@autopilot/contracts';
import { call, type SupportApiDeps } from '../lib/support-api.js';
import { serverDeps } from '../lib/server-api.js';
import {
  OK,
  ReviewUnavailableError,
  type RefusedIssue,
  type ReviewOutcome,
  type ResumeFileOutcome,
  type ReviewSource,
} from './source-types.js';
import type { ReviewData } from './view.js';

async function deps(): Promise<SupportApiDeps> {
  return await serverDeps();
}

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
    first === 'client_key_reused'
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

async function loadReview(applicationId: string): Promise<ReviewData | null> {
  const res = await call(await deps(), (opts) =>
    callRoute(applicationsReview, { params: { applicationId } }, opts),
  );
  if (res.ok) {
    const r = res.value;
    return { ...r, resume: { ...r.resume, summary: r.resume.summary ?? null } };
  }
  if (res.reason === 'not_found') return null;
  throw new ReviewUnavailableError();
}

async function loadResumeFile(
  applicationId: string,
  format: Parameters<ReviewSource['resumeFile']>[1],
): Promise<ResumeFileOutcome> {
  const res = await call(await deps(), async (opts): Promise<ResumeFileOutcome> => {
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
  return res.ok ? res.value : { ok: false, kind: 'unavailable' };
}

export function createApiReviewSource(): ReviewSource {
  /** Runs one decision; the route's own refusals become values, never exceptions. */
  const decide = async (run: (opts: Parameters<typeof callRoute>[2]) => Promise<unknown>) => {
    const res = await call(await deps(), async (opts): Promise<ReviewOutcome> => {
      try {
        await run(opts);
        return OK;
      } catch (err) {
        return outcomeOf(err);
      }
    });
    return res.ok ? res.value : ({ ok: false, kind: 'unavailable' } as const);
  };
  return {
    load: loadReview,
    saveEdit: (applicationId, data, clientKey) =>
      decide((opts) =>
        callRoute(
          applicationsReviewEdit,
          {
            params: { applicationId },
            body: { clientKey, baseVersion: data.draftVersion ?? 0, resume: data.resume },
          },
          opts,
        ),
      ),
    approveCoverTemplate: (applicationId) =>
      decide((opts) =>
        callRoute(applicationsReviewApproveCover, { params: { applicationId }, body: {} }, opts),
      ),
    approve: (applicationId, draftVersion, clientKey) =>
      decide((opts) =>
        callRoute(
          applicationsReviewApprove,
          { params: { applicationId }, body: { clientKey, draftVersion } },
          opts,
        ),
      ),
    resumeFile: loadResumeFile,
    skip: (applicationId, reason, clientKey) => {
      const parsed = SkipReasonSchema.safeParse(reason);
      return decide((opts) =>
        callRoute(
          applicationsReviewSkip,
          {
            params: { applicationId },
            body: { clientKey, reason: parsed.success ? parsed.data : 'skip_other' },
          },
          opts,
        ),
      );
    },
  };
}
