/** Fixture insight for browser tests only; loaded by `e2e-sources.ts`, never by a page. */
import type { InsightCard, InsightSource } from './insight.js';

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
