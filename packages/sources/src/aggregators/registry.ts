/** Aggregator registry, flags, call limits and attribution rendering (T-305). */
import type { JobRecord, SourceConnector } from '../core/connector.js';
import type { HostPolicy } from '../core/politeness.js';
import { arbeitnowConnector, ARBEITNOW_SOURCE_KEY } from './arbeitnow.js';
import {
  ADZUNA_SOURCE_KEY,
  createAdzunaConnector,
  usajobsConnector,
  USAJOBS_SOURCE_KEY,
  type AdzunaCredentials,
} from './gated.js';
import { hnConnector, HN_SOURCE_KEY } from './hn.js';
import { museConnector, MUSE_SOURCE_KEY } from './muse.js';

export interface AggregatorMeta {
  readonly key: string;
  /** On at launch. Licence-gated sources are false until a licence review is recorded. */
  readonly enabledByDefault: boolean;
  /** Feature flag that turns a gated source on. */
  readonly flag: string;
  /** Upper bound on requests per list() call, enforced by the connector's page cap. */
  readonly maxRequestsPerList: number;
  readonly attribution: { readonly text: string; readonly url: string };
  /** Host pacing for the discovery runtime's hostOverrides. */
  readonly host: string;
  readonly hostPolicy: HostPolicy;
}

export const AGGREGATOR_META: readonly AggregatorMeta[] = [
  {
    key: HN_SOURCE_KEY,
    enabledByDefault: true,
    flag: 'source_hn_whos_hiring',
    maxRequestsPerList: 6,
    attribution: { text: 'via Hacker News "Who is hiring?"', url: 'https://news.ycombinator.com/' },
    host: 'hn.algolia.com',
    hostPolicy: { maxConcurrent: 1, minIntervalMs: 2000 },
  },
  {
    key: MUSE_SOURCE_KEY,
    enabledByDefault: true,
    flag: 'source_the_muse',
    maxRequestsPerList: 5,
    attribution: { text: 'via The Muse', url: 'https://www.themuse.com/' },
    host: 'www.themuse.com',
    hostPolicy: { maxConcurrent: 1, minIntervalMs: 5000 },
  },
  {
    key: ARBEITNOW_SOURCE_KEY,
    enabledByDefault: true,
    flag: 'source_arbeitnow',
    maxRequestsPerList: 3,
    attribution: { text: 'via Arbeitnow', url: 'https://www.arbeitnow.com/' },
    host: 'www.arbeitnow.com',
    hostPolicy: { maxConcurrent: 1, minIntervalMs: 3000 },
  },
  {
    key: ADZUNA_SOURCE_KEY,
    enabledByDefault: false,
    flag: 'source_adzuna',
    maxRequestsPerList: 1,
    attribution: { text: 'Jobs by Adzuna', url: 'https://www.adzuna.com/' },
    host: 'api.adzuna.com',
    hostPolicy: { maxConcurrent: 1, minIntervalMs: 5000 },
  },
  {
    key: USAJOBS_SOURCE_KEY,
    enabledByDefault: false,
    flag: 'source_usajobs',
    maxRequestsPerList: 1,
    attribution: { text: 'via USAJOBS', url: 'https://www.usajobs.gov/' },
    host: 'data.usajobs.gov',
    hostPolicy: { maxConcurrent: 1, minIntervalMs: 5000 },
  },
];

export type FlagLookup = (flag: string) => boolean | undefined;

export interface AggregatorOptions {
  /** Explicit overrides by feature flag; unset means the source's default. */
  readonly flags?: FlagLookup;
  readonly adzuna?: AdzunaCredentials;
}

function metaFor(key: string): AggregatorMeta {
  const m = AGGREGATOR_META.find((x) => x.key === key);
  if (m === undefined) throw new Error(`unknown aggregator ${key}`);
  return m;
}

export function isAggregatorEnabled(key: string, flags?: FlagLookup): boolean {
  const m = metaFor(key);
  return flags?.(m.flag) ?? m.enabledByDefault;
}

/** Connectors that are on. A gated source stays off unless its flag is set (and Adzuna has keys). */
export function aggregatorConnectors(options: AggregatorOptions = {}): SourceConnector[] {
  const all: SourceConnector[] = [hnConnector, museConnector, arbeitnowConnector, usajobsConnector];
  if (options.adzuna !== undefined) all.push(createAdzunaConnector(options.adzuna));
  return all.filter((c) => isAggregatorEnabled(c.source.key, options.flags));
}

/** hostOverrides for createDiscoveryRuntime, from the per-source call limits. */
export function aggregatorHostPolicies(): Record<string, HostPolicy> {
  return Object.fromEntries(AGGREGATOR_META.map((m) => [m.host, m.hostPolicy]));
}

/** Attribution to show next to a job, or null when its terms do not ask for one. */
export function renderAttribution(
  job: Pick<JobRecord, 'sourceKey' | 'termsFlags'>,
): { text: string; url: string } | null {
  if (!job.termsFlags.attributionRequired) return null;
  const m = AGGREGATOR_META.find((x) => x.key === job.sourceKey);
  return m === undefined ? null : { ...m.attribution };
}
