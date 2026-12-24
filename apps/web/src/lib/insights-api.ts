/**
 * Server-side calls for Insights (T-724). The calls live in `@autopilot/app-client/insights`; web
 * supplies its cookie transport through `call()`.
 */
import * as api from '@autopilot/app-client/insights';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { InsightsResponse } from '@autopilot/app-client/insights';

export function loadInsights(deps: SupportApiDeps): Promise<Outcome<api.InsightsResponse>> {
  return api.loadInsights((fn) => call(deps, fn));
}

export function decideInsight(
  deps: SupportApiDeps,
  id: string,
  decision: 'accept' | 'dismiss',
): Promise<Outcome<true>> {
  return api.decideInsight((fn) => call(deps, fn), id, decision);
}
