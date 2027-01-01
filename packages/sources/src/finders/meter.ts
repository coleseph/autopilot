/**
 * Counts what a finder run uses and says when a limit is reached (T-971 D3, AC 3). Every request
 * of a run goes through `meteredFetcher`, robots.txt included, so the counts are the run's whole
 * traffic. A redirect hop counts as a request; only the last answer's body counts as bytes. The
 * clock is injected: tests and the rehearsal run on a simulated one.
 */
import type { Fetcher } from '../core/fetcher.js';
import type { FinderBudget } from './budgets.js';

export type BudgetStop = 'requests' | 'bytes' | 'time';

/** Thrown instead of making a request the run has no budget left for. */
export class FinderBudgetSpent extends Error {
  constructor(readonly reason: BudgetStop) {
    super(`source finder budget spent: ${reason}`);
    this.name = 'FinderBudgetSpent';
  }
}

export class RunMeter {
  requests = 0;
  bytes = 0;
  private readonly startedAt: number;

  constructor(
    private readonly budget: FinderBudget,
    private readonly now: () => number,
  ) {
    this.startedAt = now();
  }

  /** The limit the run has reached, checked in a fixed order, or null while it may go on. */
  spent(): BudgetStop | null {
    if (this.now() - this.startedAt >= this.budget.minutes * 60_000) return 'time';
    if (this.budget.megabytes > 0 && this.bytes >= this.budget.megabytes * 1_000_000) {
      return 'bytes';
    }
    return null;
  }

  /** As `spent`, and also whether one more request would pass the request limit. */
  beforeRequest(): BudgetStop | null {
    return this.spent() ?? (this.requests >= this.budget.requests ? 'requests' : null);
  }
}

/** A fetcher that counts into `meter` and refuses a request the budget does not cover. */
export function meteredFetcher(fetcher: Fetcher, meter: RunMeter): Fetcher {
  return async (req, signal) => {
    const stop = meter.beforeRequest();
    if (stop !== null) throw new FinderBudgetSpent(stop);
    meter.requests += 1;
    const res = await fetcher(req, signal);
    // Each redirect the fetch followed was a request of its own to somebody's server.
    meter.requests += res.redirects.length;
    meter.bytes += res.body.length;
    return res;
  };
}
