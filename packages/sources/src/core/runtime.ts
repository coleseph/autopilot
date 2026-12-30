/**
 * Wires the discovery fetch stack (T-301): safe fetcher -> host limiter -> robots for crawls. With
 * `sharedBudget` (T-714) every request start also draws from the budget all workers share.
 */
import { budgetUsageSampler, type BudgetUsageSample } from './budget-usage.js';
import { budgetFor as policyBudgetFor } from './crawl-policy.js';
import { createSafeFetcher, type FetchLimits, type Fetcher } from './fetcher.js';
import {
  SharedHostLimiter,
  sharedPoliteFetcher,
  type SharedHostLimiterOptions,
} from './host-budget.js';
import type { Resolver } from './net-policy.js';
import {
  HostLimiter,
  politeFetcher,
  type Clock,
  type HostPolicy,
  systemClock,
} from './politeness.js';
import { aggregatorSite } from './resolver.js';
import { RobotsCache } from './robots.js';
import { nodeHttpsTransport, type Transport } from './transport.js';

export interface DiscoveryRuntimeOptions {
  readonly userAgent: string;
  readonly transport?: Transport;
  readonly resolve?: Resolver;
  readonly limits?: Partial<FetchLimits>;
  readonly allowHost?: (host: string) => boolean;
  readonly hostPolicy?: HostPolicy;
  readonly hostOverrides?: Readonly<Record<string, HostPolicy>>;
  readonly clock?: Clock;
  /**
   * T-714: the shared per-host budget. Production workers always set it (AB-04). `budgetFor`
   * defaults to CRAWL_POLICY, lowered by any robots.txt Crawl-delay the runtime has cached.
   */
  readonly sharedBudget?: Omit<SharedHostLimiterOptions, 'clock' | 'budgetFor'> & {
    readonly budgetFor?: SharedHostLimiterOptions['budgetFor'];
    /**
     * The sampled `crawl.host.budget_used` metric (budgetUsageSampler, at most once per host a
     * minute or per 0.1 step). Ignored when `onAdmit` is given.
     */
    readonly onUsage?: (sample: BudgetUsageSample) => void;
  };
}

export interface DiscoveryRuntime {
  readonly fetcher: Fetcher;
  readonly limiter: HostLimiter;
  readonly robots: RobotsCache;
  /** Present when the runtime draws from the shared budget. */
  readonly shared?: SharedHostLimiter;
}

export function createDiscoveryRuntime(options: DiscoveryRuntimeOptions): DiscoveryRuntime {
  const clock = options.clock ?? systemClock;
  const safe = createSafeFetcher({
    transport: options.transport ?? nodeHttpsTransport(),
    userAgent: options.userAgent,
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    // T-951: checked on every hop, so a redirect cannot lead a crawl to a site we never fetch.
    allowHost: (host) => aggregatorSite(host) === undefined && (options.allowHost?.(host) ?? true),
  });
  const limiter = new HostLimiter(options.hostPolicy, clock, options.hostOverrides);
  // The budget reads robots' cached Crawl-delay; robots is set below, after the fetcher exists.
  const late: { robots?: RobotsCache } = {};
  const sb = options.sharedBudget;
  const onAdmit =
    sb?.onAdmit ??
    (sb?.onUsage === undefined ? undefined : budgetUsageSampler({ emit: sb.onUsage, clock }));
  const shared =
    sb === undefined
      ? undefined
      : new SharedHostLimiter(limiter, {
          store: sb.store,
          ...(sb.maxPauseWaitMs === undefined ? {} : { maxPauseWaitMs: sb.maxPauseWaitMs }),
          ...(sb.jitterMs === undefined ? {} : { jitterMs: sb.jitterMs }),
          ...(sb.onUnavailable === undefined ? {} : { onUnavailable: sb.onUnavailable }),
          ...(onAdmit === undefined ? {} : { onAdmit }),
          budgetFor:
            sb.budgetFor ?? ((host) => policyBudgetFor(host, late.robots?.crawlDelayMsFor(host))),
          clock,
        });
  const fetcher =
    shared === undefined
      ? politeFetcher(safe, limiter, clock)
      : sharedPoliteFetcher(safe, shared, clock);
  const productToken = options.userAgent.split('/')[0] ?? options.userAgent;
  const robots = new RobotsCache(fetcher, productToken, clock);
  late.robots = robots;
  return {
    fetcher,
    limiter,
    robots,
    ...(shared === undefined ? {} : { shared }),
  };
}
