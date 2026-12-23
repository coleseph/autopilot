/** Shared helpers for the board connectors (T-302). */
import type { TermsFlags } from '@autopilot/contracts';
import type { DiscoveryClient } from '../core/connector.js';
import type { FetchResult } from '../core/fetcher.js';

export const TERMS_REVIEWED_AT = '2026-12-19';

export function publicApiTerms(source: string): TermsFlags {
  return {
    v: 1,
    source,
    access: 'public_api',
    automatedApply: 'allowed',
    attributionRequired: false,
    rawRetentionDays: 90,
    reviewedAt: TERMS_REVIEWED_AT,
  };
}

/** Thrown for a response the board returned that we can't use; the message carries no content. */
export class ConnectorError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ConnectorError';
  }
}

/** Slugs go into URL paths, so they are restricted to what ATS boards actually use. */
export function assertSlug(slug: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(slug)) {
    throw new ConnectorError('bad_slug', 'board slug has unexpected characters');
  }
  return slug;
}

/** JSON body of a 200 response. Anything else is an error that names the status only. */
export function jsonBody(res: FetchResult, what: string): unknown {
  if (res.status < 200 || res.status >= 300) {
    throw new ConnectorError(
      `http_${String(res.status)}`,
      `${what} answered ${String(res.status)}`,
    );
  }
  const type = (res.headers['content-type'] ?? '').toLowerCase();
  if (!type.includes('json')) {
    // Lever sometimes answers an unknown or throttled site with an HTML page.
    throw new ConnectorError('not_json', `${what} did not return JSON`);
  }
  try {
    return JSON.parse(res.body.toString('utf8'));
  } catch {
    throw new ConnectorError('bad_json', `${what} returned invalid JSON`);
  }
}

/** The validators a conditional list request sends (T-714 §3.3); null means none stored. */
export interface ListValidators {
  readonly etag: string | null;
  readonly lastModified?: string | null | undefined;
}

export async function getJson(
  client: DiscoveryClient,
  url: string,
  what: string,
  cond: ListValidators,
  signal?: AbortSignal,
): Promise<
  | { notModified: true }
  | { notModified: false; json: unknown; etag?: string; lastModified?: string }
> {
  const ifModifiedSince = safeLastModified(cond.lastModified ?? undefined);
  const res = await client.fetch(
    {
      url,
      accept: 'application/json',
      ...(cond.etag === null ? {} : { etag: cond.etag }),
      ...(ifModifiedSince === undefined ? {} : { lastModified: ifModifiedSince }),
    },
    signal,
  );
  if (res.notModified) return { notModified: true };
  return {
    notModified: false,
    json: jsonBody(res, what),
    ...validators(res),
  };
}

/** RFC 9110 IMF-fixdate, the only Last-Modified form we echo back (the obsolete forms are dropped). */
const HTTP_DATE =
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;
export const MAX_LAST_MODIFIED_LENGTH = 64;

/**
 * A third-party Last-Modified we may send back as If-Modified-Since: an IMF-fixdate of at most 64
 * characters, or nothing. Anything else is dropped, which only costs the board a conditional.
 */
export function safeLastModified(value: string | undefined): string | undefined {
  if (value === undefined || value.length > MAX_LAST_MODIFIED_LENGTH) return undefined;
  return HTTP_DATE.test(value) ? value : undefined;
}

/** The response validators to store for the next conditional request. */
export function validators(res: { readonly etag?: string; readonly lastModified?: string }): {
  etag?: string;
  lastModified?: string;
} {
  const lastModified = safeLastModified(res.lastModified);
  return {
    ...(res.etag === undefined ? {} : { etag: res.etag }),
    ...(lastModified === undefined ? {} : { lastModified }),
  };
}

export function parseDate(value: string | number | null | undefined): Date | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export function remoteFromText(text: string | undefined): 'remote' | 'hybrid' | undefined {
  if (text === undefined) return undefined;
  const t = text.toLowerCase();
  if (t.includes('hybrid')) return 'hybrid';
  if (t.includes('remote')) return 'remote';
  return undefined;
}

/** Drops keys whose value is undefined, so exactOptionalPropertyTypes accepts the result. */
export function defined<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** A slug used as a hostname label: no dots, so it can't change the registered domain. */
export function assertHostLabel(slug: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(slug)) {
    throw new ConnectorError('bad_slug', 'board slug is not a valid host label');
  }
  return slug.toLowerCase();
}
