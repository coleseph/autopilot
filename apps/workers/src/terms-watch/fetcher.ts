/**
 * The terms watcher's fetcher (T-953 D5, watchdog condition 4): the discovery SSRF-safe fetcher,
 * narrowed to the register's terms-page hosts. The requested URL and every redirect hop (three at
 * most) must be on that list, the body is capped before anything parses it, and no cookie is ever
 * sent (the fetcher keeps none).
 */
import {
  createSafeFetcher,
  nodeHttpsTransport,
  type Fetcher,
  type Resolver,
  type Transport,
} from '@autopilot/sources';
import { TERMS_WATCH_HOSTS } from './targets.js';

/** Bytes read before parsing: a terms page is far smaller than this. */
export const TERMS_PAGE_MAX_BYTES = 1_048_576;

export interface TermsFetcherOptions {
  /** `Name/1.0 (+https://contact-page)`, as the crawler's. */
  readonly userAgent: string;
  readonly hosts?: readonly string[];
  readonly transport?: Transport;
  readonly resolve?: Resolver;
}

export function createTermsFetcher(options: TermsFetcherOptions): Fetcher {
  const hosts = new Set(options.hosts ?? TERMS_WATCH_HOSTS);
  return createSafeFetcher({
    transport: options.transport ?? nodeHttpsTransport(),
    userAgent: options.userAgent,
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
    allowHost: (host) => hosts.has(host),
    limits: {
      maxBytes: TERMS_PAGE_MAX_BYTES,
      maxWireBytes: TERMS_PAGE_MAX_BYTES,
      timeoutMs: 20_000,
      maxRedirects: 3,
    },
  });
}
