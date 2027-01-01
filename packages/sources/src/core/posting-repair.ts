/**
 * One bad posting never blocks a board (T-822, F-47). A posting is turned into a job record on its
 * own: what is harmless is repaired and counted, what cannot be stored is set aside with a reason
 * code and a field path (never posting text), and every other posting of the board is stored.
 *
 * Repairs:
 * - a title over 300 characters is cut at a word;
 * - a description over 100,000 characters is cut;
 * - a pay range that cannot be read (negative, not a number, minimum over maximum, or outside the
 *   sanity range of its currency) becomes no pay;
 * - an `http` careers link becomes `https` when the host answers on https, and otherwise the hiring
 *   system's own page for the posting; an unusable apply link is dropped;
 * - a link to LinkedIn, Indeed or Glassdoor is never requested, and on a hiring system's board it
 *   is replaced by the system's own page.
 */
import { z } from 'zod';
import {
  NormalizedJobSchema,
  payFiguresFit,
  stampJobRecord,
  type BoardRef,
  type DiscoveryClient,
  type JobRecord,
  type RawPosting,
  type SourceConnector,
} from './connector.js';
import { aggregatorSite } from './resolver.js';

export const TITLE_MAX = 300;
export const DESCRIPTION_MAX = 100_000;
/**
 * The sanity range of a pay figure, in whole units of its currency (T-822, F-48). The pay columns
 * are bigint, so the ceiling is about what a real salary can be, not what the column holds: one
 * hundred million a year, or a trillion in a currency whose unit is small (2,400,000,000 rupiah
 * a year is an ordinary salary). A figure outside the range is a data error and becomes no pay.
 */
export const PAY_MAX = 100_000_000;
export const PAY_MAX_SMALL_UNIT = 1_000_000_000_000;
const SMALL_UNIT = new Set([
  ...['IDR', 'VND', 'IRR', 'KRW', 'JPY', 'LAK', 'UZS', 'GNF', 'PYG', 'KHR', 'UGX', 'COP', 'CLP'],
  ...['HUF', 'TZS', 'MMK', 'LBP', 'SLL', 'SLE', 'MGA', 'BIF', 'RWF', 'NGN', 'KZT', 'ARS', 'INR'],
  ...['PKR', 'LKR', 'BDT', 'NPR', 'MNT', 'IQD', 'SYP', 'YER', 'SOS', 'CDF', 'MWK', 'ZMW', 'KES'],
  ...['XOF', 'XAF', 'XPF', 'ISK', 'RSD', 'RUB', 'AMD', 'ALL', 'DZD', 'CRC', 'KPW', 'VES', 'TRY'],
]);

/** The largest yearly pay accepted in `currency` (the wider ceiling only for a listed currency). */
export function payCeiling(currency: unknown): number {
  return typeof currency === 'string' && SMALL_UNIT.has(currency) ? PAY_MAX_SMALL_UNIT : PAY_MAX;
}

export type RepairCode =
  | 'title_cut'
  | 'text_cut'
  | 'pay_dropped'
  | 'link_upgraded'
  | 'link_replaced'
  | 'apply_link_dropped'
  | 'detail_unreadable';

export type QuarantineReason =
  /** The list entry does not have the shape the connector reads. */
  | 'entry_unreadable'
  /** The connector could not turn the posting into a record. */
  | 'normalize_failed'
  /** The record failed validation after every repair. */
  | 'record_invalid'
  /** No https link to the posting could be found. */
  | 'no_link';

/** A posting set aside: why, and where in the entry. Never any of its text. */
export interface QuarantinedPosting {
  readonly sourceKey: string;
  readonly externalId: string;
  readonly reason: QuarantineReason;
  readonly path: string;
}

/** Field paths come from our own schemas; anything else is dropped before it is stored. */
export function safePath(path: readonly PropertyKey[]): string {
  return path
    .map((p) => String(p).replace(/[^A-Za-z0-9_-]/gu, ''))
    .filter((p) => p !== '')
    .join('.')
    .slice(0, 200);
}

/** Says whether a host answers on https. Never throws, except when the refresh was aborted. */
export interface LinkProbe {
  answersHttps(url: URL, signal?: AbortSignal): Promise<boolean>;
}

/**
 * True when the host belongs to a site the crawler never requests: LinkedIn, Indeed or Glassdoor
 * (CLAUDE.md, ADR-0011), under any subdomain or country ending, and LinkedIn's short links.
 */
export function neverAsked(host: string): boolean {
  return aggregatorSite(host) !== undefined || host.toLowerCase().split('.').includes('lnkd');
}

/**
 * The most different hosts one board refresh checks. The postings choose these hosts, so without a
 * cap one listing could aim a request at each of thousands of hosts; past the cap the answer is
 * "no" without a request, and the hiring system's own page is used.
 */
export const PROBE_HOSTS_MAX = 5;

/**
 * A probe that asks each host once: one GET of the https form of the first link seen for it,
 * through the crawl client (robots.txt, SSRF policy and the host budget all apply). A refusal, a
 * bot check, an error or a status of 400 or more all mean "no": nothing is retried. It never asks
 * LinkedIn, Indeed or Glassdoor, and never more than `PROBE_HOSTS_MAX` hosts.
 */
export function createLinkProbe(client: DiscoveryClient, maxHosts = PROBE_HOSTS_MAX): LinkProbe {
  const byHost = new Map<string, Promise<boolean>>();
  return {
    answersHttps(url, signal) {
      const host = url.hostname.toLowerCase();
      if (neverAsked(host)) return Promise.resolve(false);
      const known = byHost.get(host);
      if (known !== undefined) return known;
      if (byHost.size >= maxHosts) return Promise.resolve(false);
      const asked = client.fetch({ url: url.href, accept: 'text/html' }, signal).then(
        (res) => res.status < 400,
        (err: unknown) => {
          if (signal?.aborted === true) throw err;
          // A site that refuses the probe (robots.txt, a bot check, an error) is simply not used:
          // the board itself is unaffected, and nothing is asked twice.
          return false;
        },
      );
      byHost.set(host, asked);
      return asked;
    },
  };
}

const HttpsUrl = z.url({ protocol: /^https$/u }).max(2048);
const isHttps = (v: unknown): v is string => HttpsUrl.safeParse(v).success;

/** An https link to a site we never request (see `neverAsked`). */
function pointsAtNeverAsked(value: unknown): boolean {
  if (!isHttps(value)) return false;
  try {
    return neverAsked(new URL(value).hostname);
  } catch {
    return false;
  }
}

/** The https form of an http link, or null when the value is not an http link at all. */
function upgraded(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:') return null;
  url.protocol = 'https:';
  if (url.port === '80') url.port = '';
  return isHttps(url.href) ? url : null;
}

/** Cuts at the last word boundary that keeps at least half of the room; otherwise a hard cut. */
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const at = head.search(/\s+\S*$/u);
  return (at >= max / 2 ? head.slice(0, at) : head).trimEnd();
}

function payReadable(min: unknown, max: unknown, currency: unknown, period: unknown): boolean {
  const ceiling = payCeiling(currency);
  const ok = (v: unknown): boolean =>
    v === undefined ||
    (typeof v === 'number' &&
      payFiguresFit({ compMin: v, payPeriod: period as 'year' | undefined }) &&
      v >= 0 &&
      v <= ceiling);
  if (!ok(min) || !ok(max)) return false;
  if (typeof min === 'number' && typeof max === 'number' && min > max) return false;
  return currency === undefined || (typeof currency === 'string' && /^[A-Z]{3}$/u.test(currency));
}

export interface BuildContext {
  readonly probe?: LinkProbe | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type BuiltPosting =
  | { readonly record: JobRecord; readonly repairs: readonly RepairCode[] }
  | { readonly quarantine: { readonly reason: QuarantineReason; readonly path: string } };

type Draft = Record<string, unknown>;

async function repairLinks(
  draft: Draft,
  fallback: string | null,
  ctx: BuildContext,
  repairs: RepairCode[],
): Promise<boolean> {
  const answers = async (url: URL | null): Promise<boolean> =>
    url !== null &&
    ctx.probe !== undefined &&
    // Whatever probe is passed in, the three sites are never asked and never upgraded to.
    !neverAsked(url.hostname) &&
    (await ctx.probe.answersHttps(url, ctx.signal));
  // A posting of a hiring system that links to LinkedIn, Indeed or Glassdoor gets the system's own
  // page instead: the stored link is the one later steps open.
  if (fallback !== null && isHttps(fallback)) {
    if (pointsAtNeverAsked(draft['canonicalUrl'])) {
      draft['canonicalUrl'] = fallback;
      repairs.push('link_replaced');
    }
    if (pointsAtNeverAsked(draft['applyUrl'])) {
      delete draft['applyUrl'];
      repairs.push('apply_link_dropped');
    }
  }
  if (!isHttps(draft['canonicalUrl'])) {
    const https = upgraded(draft['canonicalUrl']);
    if (https !== null && (await answers(https))) {
      draft['canonicalUrl'] = https.href;
      repairs.push('link_upgraded');
    } else if (fallback !== null && isHttps(fallback)) {
      draft['canonicalUrl'] = fallback;
      repairs.push('link_replaced');
    } else {
      return false;
    }
  }
  if (draft['applyUrl'] !== undefined && !isHttps(draft['applyUrl'])) {
    const https = upgraded(draft['applyUrl']);
    if (https !== null && (await answers(https))) {
      draft['applyUrl'] = https.href;
      repairs.push('link_upgraded');
    } else {
      delete draft['applyUrl'];
      repairs.push('apply_link_dropped');
    }
  }
  return true;
}

function repairFields(draft: Draft, repairs: RepairCode[]): void {
  const title = draft['title'];
  if (typeof title === 'string' && title.length > TITLE_MAX) {
    draft['title'] = cutAtWord(title, TITLE_MAX);
    repairs.push('title_cut');
  }
  const text = draft['descriptionText'];
  if (typeof text === 'string' && text.length > DESCRIPTION_MAX) {
    draft['descriptionText'] = text.slice(0, DESCRIPTION_MAX);
    repairs.push('text_cut');
  }
  const period = draft['payPeriod'];
  for (const key of ['compMin', 'compMax'] as const) {
    const v = draft[key];
    // A fraction of a currency unit is not a reason to lose the range (an hour keeps its cents).
    if (typeof v === 'number' && Number.isFinite(v))
      draft[key] =
        period === 'hour' || period === 'month' ? Math.round(v * 100) / 100 : Math.round(v);
  }
  if (!payReadable(draft['compMin'], draft['compMax'], draft['compCurrency'], period)) {
    delete draft['compMin'];
    delete draft['compMax'];
    delete draft['compCurrency'];
    delete draft['payPeriod'];
    repairs.push('pay_dropped');
  }
}

/** The hiring system's own page for the posting, or null when the connector has none. */
function ownPage(connector: SourceConnector, posting: RawPosting, board: BoardRef): string | null {
  try {
    return connector.postingUrl?.(posting, board) ?? null;
  } catch {
    return null;
  }
}

/**
 * Builds one posting's job record. Only an aborted refresh throws; every other problem is either
 * repaired or returned as a quarantine with its reason.
 */
export async function buildJobRecord(
  connector: SourceConnector,
  posting: RawPosting,
  board: BoardRef,
  listingHash: string | undefined,
  ctx: BuildContext = {},
): Promise<BuiltPosting> {
  let draft: Draft;
  try {
    draft = { ...connector.normalize(posting, board) };
  } catch {
    return { quarantine: { reason: 'normalize_failed', path: '' } };
  }
  const repairs: RepairCode[] = [];
  repairFields(draft, repairs);
  const fallback = ownPage(connector, posting, board);
  if (!(await repairLinks(draft, fallback, ctx, repairs))) {
    return { quarantine: { reason: 'no_link', path: 'canonicalUrl' } };
  }
  const parsed = NormalizedJobSchema.safeParse(draft);
  if (!parsed.success) {
    return {
      quarantine: { reason: 'record_invalid', path: safePath(parsed.error.issues[0]?.path ?? []) },
    };
  }
  return { record: stampJobRecord(connector, parsed.data, posting, board, listingHash), repairs };
}

/** The share of a listing that may be unreadable before the board itself fails (T-822). */
export const MIN_BAD_TO_FAIL = 5;

/** True when more than half of a listing, and at least five postings, could not be read. */
export function shapeChanged(bad: number, total: number): boolean {
  return bad >= MIN_BAD_TO_FAIL && bad * 2 > total;
}
