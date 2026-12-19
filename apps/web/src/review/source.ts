/**
 * Where the review screen gets its data and where its decisions go (T-412). The production source
 * is the API (`GET /v1/applications/:id/review`, api-source.ts); saving an edit and approving
 * still report "unavailable" until their routes ship, and the page shows an error state, never
 * invented data. Browser tests register a fixture source (instrumentation.ts).
 */
import { createApiReviewSource } from './api-source.js';
import { ReviewUnavailableError, type ReviewSource } from './source-types.js';

export { ReviewUnavailableError, type ReviewSource };

const KEY = Symbol.for('autopilot.web.reviewSource');
type Holder = { [KEY]?: ReviewSource };

export function registerReviewSource(source: ReviewSource): void {
  (globalThis as Holder)[KEY] = source;
}

export function getReviewSource(): ReviewSource {
  return (globalThis as Holder)[KEY] ?? createApiReviewSource();
}
