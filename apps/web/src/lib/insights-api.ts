/**
 * Server-side calls for Insights (T-724) and the Today insight card. The API applies the minimum
 * sample gate; nothing here recomputes a statistic.
 */
import {
  callRoute,
  insightsAccept,
  insightsDismiss,
  insightsList,
  type InsightsResponse,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { InsightsResponse };

export function loadInsights(deps: SupportApiDeps): Promise<Outcome<InsightsResponse>> {
  return call(deps, (opts) => callRoute(insightsList, undefined, opts));
}

export function decideInsight(
  deps: SupportApiDeps,
  id: string,
  decision: 'accept' | 'dismiss',
): Promise<Outcome<true>> {
  return call(deps, async (opts) => {
    await callRoute(
      decision === 'accept' ? insightsAccept : insightsDismiss,
      { params: { insightId: id } },
      opts,
    );
    return true as const;
  });
}
