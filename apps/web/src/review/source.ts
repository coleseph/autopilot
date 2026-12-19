/**
 * Where the review screen gets its data and where its decisions go (T-412). The production source
 * is the API (`GET /v1/applications/:id/review`, with edits saved to the application snapshot,
 * T-411); until that route ships the default source reports "unavailable" and the page shows an
 * error state, never invented data. Browser tests register a fixture source (instrumentation.ts).
 */
import type { ReviewData } from './view.js';

export interface ReviewSource {
  load(applicationId: string): Promise<ReviewData | null>;
  /** Persist an already-validated edit. */
  saveEdit(applicationId: string, data: ReviewData): Promise<void>;
  /** Records the user's approval of the first cover letter for the profile (approveCoverTemplateFor). */
  approveCoverTemplate(applicationId: string): Promise<void>;
  approve(applicationId: string): Promise<void>;
  skip(applicationId: string): Promise<void>;
}

const KEY = Symbol.for('autopilot.web.reviewSource');
type Holder = { [KEY]?: ReviewSource };

export function registerReviewSource(source: ReviewSource): void {
  (globalThis as Holder)[KEY] = source;
}

export class ReviewUnavailableError extends Error {
  constructor() {
    super('review source is not available');
  }
}

export function getReviewSource(): ReviewSource {
  const source = (globalThis as Holder)[KEY];
  if (source) return source;
  const unavailable = (): Promise<never> => Promise.reject(new ReviewUnavailableError());
  return {
    load: unavailable,
    saveEdit: unavailable,
    approveCoverTemplate: unavailable,
    approve: unavailable,
    skip: unavailable,
  };
}
