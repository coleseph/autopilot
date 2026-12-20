/**
 * Wires the discovery fetch stack (T-301): safe fetcher -> host limiter -> robots for crawls. With
 * `sharedBudget` (T-714) every request start also draws from the budget all workers share.
 */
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
    ...(options.allowHost === undefined ? {} : { allowHost: options.allowHost }),
  });
  const limiter = new HostLimiter(options.hostPolicy, clock, options.hostOverrides);
  // The budget reads robots' cached Crawl-delay; robots is set below, after the fetcher exists.
  const late: { robots?: RobotsCache } = {};
  const shared =
    options.sharedBudget === undefined
      ? undefined
      : new SharedHostLimiter(limiter, {
          ...options.sharedBudget,
          budgetFor:
            options.sharedBudget.budgetFor ??
            ((host) => policyBudgetFor(host, late.robots?.crawlDelayMsFor(host))),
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
