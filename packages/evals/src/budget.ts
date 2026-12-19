/** Cost caps (docs/design/T-113.md section 8). Money is in micro-USD like the gateway ledger. */
export const NIGHTLY_CAP_USD = 25;
const usdToMicros = (usd: number): number => Math.round(usd * 1_000_000);

export class BudgetExceededError extends Error {
  constructor(what: string) {
    super(`eval budget exceeded: ${what}`);
    this.name = 'BudgetExceededError';
  }
}

export interface RouteEstimate {
  route: string;
  cases: number;
  samples: number;
  /** Mean cost per call from the last run, or the ceiling-based price when there is no history. */
  perCallMicros: number;
  routeCapUsd: number;
}

/** Refuses to start when the estimate is over the run cap or any route's own cap. */
export function assertWithinBudget(
  estimates: readonly RouteEstimate[],
  nightlyCapUsd = NIGHTLY_CAP_USD,
): number {
  let total = 0;
  for (const e of estimates) {
    const cost = e.cases * e.samples * e.perCallMicros;
    if (cost > usdToMicros(e.routeCapUsd))
      throw new BudgetExceededError(`${e.route} estimate is over its cap`);
    total += cost;
  }
  if (total > usdToMicros(nightlyCapUsd))
    throw new BudgetExceededError('estimate is over the run cap');
  return total;
}

/** In-run meter: a route that crosses its cap is voided, never counted as a pass. */
export function createCostMeter(capUsd: number): { charge(micros: number): void; spent(): number } {
  let spent = 0;
  const cap = usdToMicros(capUsd);
  return {
    charge(micros) {
      spent += micros;
      if (spent > cap) throw new BudgetExceededError('route cap reached during the run');
    },
    spent: () => spent,
  };
}
