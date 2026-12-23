/**
 * Samples the `crawl.host.budget_used` metric (T-714 §6.4) from SharedHostLimiter's `onAdmit`.
 *
 * One line per admitted fetch would be up to 6,000 log lines per host an hour, so a host reports at
 * most once per `minIntervalMs`, and also whenever its ratio climbs into a higher `step` bucket.
 * The alarm reads the Maximum, so the climbs it must see are never sampled away.
 */
import { CRAWL_POLICY, hostClass, type CrawlPolicy, type HostClass } from './crawl-policy.js';
import { systemClock, type Clock } from './politeness.js';

export interface BudgetUsageSample {
  readonly hostClass: HostClass;
  /** Share of the host's hourly cap used this hour, 0 to 1, three decimals. */
  readonly ratio: number;
}

export interface BudgetUsageSamplerOptions {
  readonly emit: (sample: BudgetUsageSample) => void;
  readonly clock?: Clock;
  readonly policy?: CrawlPolicy;
  /** Default one minute. */
  readonly minIntervalMs?: number;
  /** Default 0.1. */
  readonly step?: number;
  /** Hosts remembered before the oldest are forgotten. Default 10,000. */
  readonly maxHosts?: number;
}

interface LastSample {
  readonly atMs: number;
  readonly bucket: number;
}

/** Returns an `onAdmit` callback for SharedHostLimiter. Host names never leave this function. */
export function budgetUsageSampler(
  opts: BudgetUsageSamplerOptions,
): (host: string, usedThisHour: number, perHour: number) => void {
  const clock = opts.clock ?? systemClock;
  const policy = opts.policy ?? CRAWL_POLICY;
  const minIntervalMs = opts.minIntervalMs ?? 60_000;
  const step = opts.step ?? 0.1;
  const maxHosts = opts.maxHosts ?? 10_000;
  const last = new Map<string, LastSample>();
  return (host, usedThisHour, perHour) => {
    if (perHour <= 0) return;
    const ratio = Math.min(1, Math.max(0, usedThisHour / perHour));
    const bucket = Math.floor(ratio / step);
    const now = clock.now();
    const prev = last.get(host);
    if (prev !== undefined && now - prev.atMs < minIntervalMs && bucket <= prev.bucket) return;
    // Re-insert so the Map's order stays oldest-first for the size cap.
    last.delete(host);
    last.set(host, { atMs: now, bucket });
    if (last.size > maxHosts) {
      const oldest = last.keys().next().value;
      if (oldest !== undefined) last.delete(oldest);
    }
    opts.emit({ hostClass: hostClass(host, policy), ratio: Math.round(ratio * 1000) / 1000 });
  };
}
