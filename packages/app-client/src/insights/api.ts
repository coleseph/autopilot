/**
 * Calls for Insights (T-724) and the Today insight card. The API applies the minimum sample gate;
 * nothing here recomputes a statistic.
 */
import {
  callRoute,
  insightsAccept,
  insightsDismiss,
  insightsList,
  type InsightsResponse,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { InsightsResponse };

export function loadInsights(call: Call): Promise<Outcome<InsightsResponse>> {
  return call((opts) => callRoute(insightsList, undefined, opts));
}

export function decideInsight(
  call: Call,
  id: string,
  decision: 'accept' | 'dismiss',
): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(
      decision === 'accept' ? insightsAccept : insightsDismiss,
      { params: { insightId: id } },
      opts,
    );
    return true as const;
  });
}
