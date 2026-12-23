/**
 * The workers' discovery runtime (T-714): every crawl draws from the shared per-host budget, and the
 * budget's two metrics go out through the redacting logger:
 *
 * - `crawl.host.budget_used` {hostClass, ratio}, sampled (at most once per host a minute, or when
 *   the ratio climbs a 0.1 step), for the `crawl-host-budget-high` alarm;
 * - `crawl.budget_unavailable` once per store failure, for the `crawl-budget-unavailable` alarm.
 *
 * Host names are never logged. T-703's scheduler builds its tick runtime through this function.
 */
import type { Logger } from '@autopilot/observability';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';
import {
  createDiscoveryRuntime,
  type DiscoveryRuntime,
  type DiscoveryRuntimeOptions,
  type HostBudgetStore,
} from '@autopilot/sources';

export interface WorkerDiscoveryRuntimeOptions extends Omit<
  DiscoveryRuntimeOptions,
  'sharedBudget'
> {
  /** The shared KvStore wrapped with the `crawl:` key prefix (workers cache user). */
  readonly budgetStore: HostBudgetStore;
  readonly log: Logger;
}

export function createWorkerDiscoveryRuntime(
  options: WorkerDiscoveryRuntimeOptions,
): DiscoveryRuntime & { readonly shared: NonNullable<DiscoveryRuntime['shared']> } {
  const { budgetStore, log, ...rest } = options;
  const runtime = createDiscoveryRuntime({
    ...rest,
    sharedBudget: {
      store: budgetStore,
      onUsage: ({ hostClass, ratio }) => {
        log.info('crawl host budget used', {
          event: METRIC_EVENTS.crawlHostBudgetUsed,
          hostClass,
          ratio,
        });
      },
      onUnavailable: () => {
        log.warn('crawl budget unavailable', { event: METRIC_EVENTS.crawlBudgetUnavailable });
      },
    },
  });
  const { shared } = runtime;
  if (shared === undefined) throw new Error('discovery runtime without a shared budget');
  return { ...runtime, shared };
}
