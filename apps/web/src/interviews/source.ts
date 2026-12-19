/**
 * Where the interview queue gets its data (T-506). The production source is the API
 * (`GET /v1/interviews`, fed by interview-request email events); until it ships the default source
 * reports "unavailable" and the page shows an error state, never invented data. Browser tests
 * register a fixture source (instrumentation.ts).
 */
import type { QueueItemFacts } from '@autopilot/core';

export interface InterviewItem extends QueueItemFacts {
  readonly id: string;
  readonly applicationId: string;
  readonly company: string;
  readonly title: string;
  /** Verified scheduling link (https, known provider) or null. */
  readonly schedulingUrl: string | null;
  readonly provider: string | null;
  /** The sender passed authentication (T-502). When false the page tells the user to check first. */
  readonly senderVerified: boolean;
}

export interface InterviewSource {
  list(): Promise<InterviewItem[]>;
}

const KEY = Symbol.for('autopilot.web.interviewSource');
type Holder = { [KEY]?: InterviewSource };

export function registerInterviewSource(source: InterviewSource): void {
  (globalThis as Holder)[KEY] = source;
}

export class InterviewsUnavailableError extends Error {
  constructor() {
    super('interview source is not available');
  }
}

export function getInterviewSource(): InterviewSource {
  const source = (globalThis as Holder)[KEY];
  if (source) return source;
  return { list: () => Promise.reject(new InterviewsUnavailableError()) };
}
