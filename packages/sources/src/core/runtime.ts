/** Wires the discovery fetch stack (T-301): safe fetcher -> host limiter -> robots for crawls. */
import { createSafeFetcher, type FetchLimits, type Fetcher } from './fetcher.js';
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
}

export interface DiscoveryRuntime {
  readonly fetcher: Fetcher;
  readonly limiter: HostLimiter;
  readonly robots: RobotsCache;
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
  const fetcher = politeFetcher(safe, limiter, clock);
  const productToken = options.userAgent.split('/')[0] ?? options.userAgent;
  return { fetcher, limiter, robots: new RobotsCache(fetcher, productToken, clock) };
}
