/**
 * Weekly insight card source for Today (T-511). Reads the strongest recommendation from the
 * insights pipeline (T-507); the page reads `GET /v1/insights` (T-724) unless a test or fixture source is registered, and
 * the card shows an error state when the API is down, never invented numbers. The "sample too small" state stays visible
 * (watchdog review of T-507): hiding it would make the card look like it has nothing to say.
 */
export type InsightCard =
  | {
      readonly status: 'ready';
      readonly id: string;
      readonly headline: string;
      readonly detail: string;
      readonly sampleSize: number;
    }
  | { readonly status: 'too_small'; readonly sampleSize: number; readonly needed: number };

export interface InsightSource {
  top(): Promise<InsightCard | null>;
}

const KEY = Symbol.for('autopilot.web.insightSource');
type Holder = { [KEY]?: InsightSource };

export function registerInsightSource(source: InsightSource): void {
  (globalThis as Holder)[KEY] = source;
}

export class InsightUnavailableError extends Error {
  constructor() {
    super('insight source is not available');
  }
}

/** The source tests and fixture builds registered, if any. Production registers none and reads the API. */
export function getRegisteredInsightSource(): InsightSource | undefined {
  return (globalThis as Holder)[KEY];
}

export function getInsightSource(): InsightSource {
  const source = (globalThis as Holder)[KEY];
  if (source) return source;
  return { top: () => Promise.reject(new InsightUnavailableError()) };
}
