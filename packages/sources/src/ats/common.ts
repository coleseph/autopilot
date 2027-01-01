/** Shared helpers for the board connectors (T-302). */
import type { EmploymentType, TermsFlags } from '@autopilot/contracts';
import type { z } from 'zod';
import { entryHash } from '../core/cadence.js';
import { LOCATION_MAX, type DiscoveryClient, type RejectedEntry } from '../core/connector.js';
import { safePath } from '../core/posting-repair.js';
import type { FetchResult } from '../core/fetcher.js';
import { JsonItemSplitter, JsonListError } from '../core/json-items.js';

/** The places kept of one posting: the same 20 as the rules read (MAX_LOCATIONS in core). */
const LOCATIONS_KEPT = 20;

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

/** The postings of one streamed list, parsed as they arrive, and the two ends that feed them. */
function itemCollector(what: string, key: string | null) {
  const items: unknown[] = [];
  const splitter = new JsonItemSplitter(key, (json) => {
    try {
      items.push(JSON.parse(json.toString('utf8')));
    } catch {
      throw new ConnectorError('bad_json', `${what} returned invalid JSON`);
    }
  });
  const guard = (message: string, run: () => void): void => {
    try {
      run();
    } catch (err) {
      if (!(err instanceof JsonListError)) throw err;
      throw new ConnectorError('bad_json', message);
    }
  };
  return {
    items,
    feed: (chunk: Buffer): void => {
      guard(`${what} returned a posting that never ends`, () => {
        splitter.push(chunk);
      });
    },
    finish: (): void => {
      guard(`${what} returned no list`, () => {
        splitter.finish();
      });
    },
  };
}

/**
 * A list read as a stream (T-825): the postings under `key` of the answer (the whole answer when
 * `key` is null), each parsed as it arrives, so a 40 MB board is never held as one body. An answer
 * that is not a 2xx JSON one fails with the connector's usual error.
 */
export async function getJsonItems(
  client: DiscoveryClient,
  url: string,
  what: string,
  cond: ListValidators,
  key: string | null,
  signal?: AbortSignal,
  large?: { readonly onLarge: () => void },
): Promise<
  | { notModified: true }
  | { notModified: false; items: unknown[]; etag?: string; lastModified?: string }
> {
  const seen = { streamed: false };
  const { items, feed, finish } = itemCollector(what, key);
  const ifModifiedSince = safeLastModified(cond.lastModified ?? undefined);
  const res = await client.fetch(
    {
      url,
      accept: 'application/json',
      ...large,
      stream: {
        write(chunk) {
          seen.streamed = true;
          feed(chunk);
        },
        end: finish,
      },
      ...(cond.etag === null ? {} : { etag: cond.etag }),
      ...(ifModifiedSince === undefined ? {} : { lastModified: ifModifiedSince }),
    },
    signal,
  );
  if (res.notModified) return { notModified: true };
  if (!seen.streamed) {
    // A client that did not stream: an error status or a page that is not JSON throws here, and a
    // good body goes through the same splitter, never to be read as a whole but empty board.
    jsonBody(res, what);
    feed(res.body);
    finish();
  }
  return { notModified: false, items, ...validators(res) };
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

/** An entry's id under `key`, when it is a usable string or whole number; nothing else is read. */
function entryId(raw: unknown, key: string): string | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const v = (raw as Record<string, unknown>)[key];
  if (typeof v === 'number' && Number.isSafeInteger(v)) return String(v);
  return typeof v === 'string' && v !== '' && v.length <= 200 ? v : undefined;
}

/**
 * Parses each entry of a listing on its own (T-822): the envelope is parsed strictly by the
 * caller, and one entry of an unexpected shape is set aside with its id and the path of the first
 * problem instead of failing the whole board.
 */
export function readEntries<T>(
  entries: readonly unknown[],
  schema: z.ZodType<T>,
  idKey: string,
): { readonly read: T[]; readonly rejected: RejectedEntry[] } {
  const read: T[] = [];
  const rejected: RejectedEntry[] = [];
  for (const raw of entries) {
    const parsed = schema.safeParse(raw);
    if (parsed.success) {
      read.push(parsed.data);
      continue;
    }
    const externalId = entryId(raw, idKey);
    rejected.push({
      ...(externalId === undefined ? {} : { externalId }),
      path: safePath(parsed.error.issues[0]?.path ?? []),
      hash: entryHash(raw),
    });
  }
  return { read, rejected };
}

/** `rejected` for a ListResult: absent when every entry was read. */
export function rejectedPart(rejected: readonly RejectedEntry[]): {
  rejected?: readonly RejectedEntry[];
} {
  return rejected.length === 0 ? {} : { rejected };
}

/**
 * T-830: a hiring system's own employment label ("Full-time", "FullTime", "Contract", "Intern") as
 * one of our five types, or undefined when it is empty or something else. Case, spaces, hyphens and
 * underscores do not matter. Nothing is inferred from the title here: the rules do that later and
 * mark it as read from the title.
 */
export function employmentTypeOf(label: string | null | undefined): EmploymentType | undefined {
  const key = (label ?? '').toLowerCase().replace(/[^a-z]/g, '');
  switch (key) {
    case 'fulltime':
    case 'regular':
    case 'permanent':
      return 'full_time';
    case 'parttime':
      return 'part_time';
    case 'contract':
    case 'contractor':
    case 'contractual':
    case 'freelance':
      return 'contract';
    case 'intern':
    case 'internship':
    case 'coop':
      return 'internship';
    case 'temporary':
    case 'temp':
    case 'seasonal':
    case 'fixedterm':
      return 'temporary';
    default:
      return undefined;
  }
}

/**
 * T-830: every place of a posting as one string for `location`: trimmed, each place once (case
 * does not matter), at most MAX_LOCATIONS of them, joined by `; ` (the rules split on it), cut to
 * what a posting may hold. The first place stays first.
 */
export function joinLocations(places: readonly (string | null | undefined)[]): string | undefined {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const p of places) {
    const t = (p ?? '').replace(/\s+/g, ' ').replace(/;/g, ',').trim();
    if (t === '' || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    kept.push(t.slice(0, 300));
    if (kept.length === LOCATIONS_KEPT) break;
  }
  if (kept.length === 0) return undefined;
  let out = kept.join('; ');
  while (out.length > LOCATION_MAX && kept.length > 1) {
    kept.pop();
    out = kept.join('; ');
  }
  return out.slice(0, LOCATION_MAX);
}

/** How a hiring system names the period of a pay figure ("per-hour-wage", "1 YEAR", "monthly"), or undefined. */
export function payPeriodOf(
  interval: string | null | undefined,
): 'year' | 'month' | 'hour' | undefined {
  const t = (interval ?? '').toLowerCase();
  // Twice a month, every two months and the like are not a month: no conversion is documented.
  if (/semi|bi[- ]?(month|week|annual|year)|twice|quarter/.test(t)) return undefined;
  if (/year|annual/.test(t)) return 'year';
  if (/month/.test(t)) return 'month';
  if (/hour/.test(t)) return 'hour';
  return undefined; // week, day, one-time: no conversion is documented, so the pay is left out
}

/** A pay figure as stated: whole units for a year, cents for an hour or a month. */
export function statedFigure(value: number, period: 'year' | 'month' | 'hour'): number {
  return period === 'year' ? Math.round(value) : Math.round(value * 100) / 100;
}
