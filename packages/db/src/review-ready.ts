/**
 * Accept-to-review latency (T-718 §4.1). When a transition enters `awaiting_review` (review lane)
 * or `auto_ready` (auto lane), applyTransition reads when the application last entered `queued`
 * and, once the transaction commits, hands the age in seconds to the observer installed here.
 * The observer is the metrics layer (packages/observability), which depends on this package, so
 * the dependency points that way. With no observer installed, nothing is read.
 */
export type ReviewReadyLane = 'review' | 'auto';
export type ReviewReadyObserver = (lane: ReviewReadyLane, seconds: number) => void;

let observer: ReviewReadyObserver | null = null;

/** Installs (or with null, removes) the one observer. */
export function observeReviewReady(fn: ReviewReadyObserver | null): void {
  observer = fn;
}

export function reviewReadyObserver(): ReviewReadyObserver | null {
  return observer;
}
