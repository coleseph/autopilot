/**
 * The alarm that comes before the first refusal (T-980 D6). A hold reports how full its route and
 * its pot are with the hold counted; at 70% or more the gateway counts `llm.budget.near_limit` and
 * writes one log line per route or pot, process and hour. No user id goes to the metric or the line.
 */
import { defineCounter, type Logger } from '@autopilot/observability';
import type { BudgetDecision } from './budget.js';
import { NEAR_LIMIT_PERMILLE } from './pots.js';
import type { RouteShare } from './routing.js';

export const llmBudgetNearLimit = defineCounter({
  name: 'llm.budget.near_limit',
  description: 'Holds taken while a route or a pot of the day is at 70% or more of its limit',
  unit: '1',
  attributes: ['scope'],
  rollups: [[]],
});

const logged = new Set<string>();

export function noteNearLimit(
  logger: Pick<Logger, 'warn'> | undefined,
  now: Date,
  route: string,
  share: RouteShare,
  decision: BudgetDecision,
): void {
  if (!decision.ok) return;
  const hour = now.toISOString().slice(0, 13);
  const check = (scope: 'route' | 'pot', name: string, permille: number | null | undefined) => {
    if (permille === null || permille === undefined || permille < NEAR_LIMIT_PERMILLE) return;
    llmBudgetNearLimit.add(1, { scope });
    const key = `${scope}:${name}:${hour}`;
    if (logged.has(key)) return;
    if (logged.size > 2_000) logged.clear();
    logged.add(key);
    logger?.warn('llm budget near its limit', {
      event: 'llm.budget_near_limit',
      budgetScope: scope,
      budgetName: name,
      percent: Math.round(permille / 10),
    });
  };
  check('route', route, decision.routePermille);
  check('pot', share, decision.potPermille);
}
