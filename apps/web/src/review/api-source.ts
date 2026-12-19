/**
 * Production review source (T-412): reads the review data from the API with the visitor's own
 * cookies. Saving an edit and approving are separate slices (they need the snapshot write path),
 * so those still report "unavailable" and the page shows its not-available state for them.
 */
import { applicationsReview, callRoute } from '@autopilot/contracts';
import { cookies } from 'next/headers';
import { call, type SupportApiDeps } from '../lib/support-api.js';
import { ReviewUnavailableError, type ReviewSource } from './source-types.js';
import type { ReviewData } from './view.js';

async function deps(): Promise<SupportApiDeps> {
  const jar = await cookies();
  return {
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  };
}

export function createApiReviewSource(): ReviewSource {
  const unavailable = (): Promise<never> => Promise.reject(new ReviewUnavailableError());
  return {
    async load(applicationId): Promise<ReviewData | null> {
      const res = await call(await deps(), (opts) =>
        callRoute(applicationsReview, { params: { applicationId } }, opts),
      );
      if (res.ok) {
        const r = res.value;
        return { ...r, resume: { ...r.resume, summary: r.resume.summary ?? null } };
      }
      if (res.reason === 'not_found') return null;
      throw new ReviewUnavailableError();
    },
    saveEdit: unavailable,
    approveCoverTemplate: unavailable,
    approve: unavailable,
    skip: unavailable,
  };
}
