/**
 * Weekly insight card source for Today (T-511). Reads the strongest recommendation from the
 * insights pipeline (T-507); until the insights API ships the default source reports unavailable and
 * the card shows an error state, never invented numbers. The "sample too small" state stays visible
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

export function getInsightSource(): InsightSource {
  const source = (globalThis as Holder)[KEY];
  if (source) return source;
  return { top: () => Promise.reject(new InsightUnavailableError()) };
}

export function createFixtureInsightSource(
  card: InsightCard | null = FIXTURE_INSIGHT,
): InsightSource {
  return { top: () => Promise.resolve(card) };
}

export const FIXTURE_INSIGHT: InsightCard = {
  status: 'ready',
  id: 'insight-fresh-postings',
  headline: 'Fresh postings are replying more often',
  detail:
    'Applications to postings under 3 days old got replies about 2.4 times as often (64 applications).',
  sampleSize: 64,
};
