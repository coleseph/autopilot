/**
 * Source connector contract (T-301). A connector lists a board, optionally
 * fetches each posting's detail, and normalizes a raw posting into a job record.
 * Connectors never open sockets themselves: they get a DiscoveryClient, which is
 * the SSRF-safe, host-limited fetcher plus robots.txt for crawl-mode sources.
 * Every job record leaves here stamped with its source's terms flags (AC 3).
 */
import { EmploymentTypeSchema, TermsFlagsSchema, type TermsFlags } from '@autopilot/contracts';
import { z } from 'zod';
import type { FormSchema } from '../ats/form-schema.js';
import type { DetailAdds, DetailRef, FormDetail, PostingDetail } from './detail.js';
import type { Fetcher, FetchRequest, FetchResult } from './fetcher.js';
import { CrawlChallengeError, crawlChallengeOf } from './challenge.js';
import { FetchPolicyError } from './net-policy.js';
import type { RobotsCache } from './robots.js';

export interface SourceDefinition {
  readonly key: string;
  readonly name: string;
  readonly terms: TermsFlags;
  /** Licence / ToS note required before a source ships (ADR-0010). */
  readonly licenceNote: string;
}

export interface BoardRef {
  readonly id: string;
  readonly ats: string;
  readonly slug: string;
  readonly url: string | null;
  readonly etag: string | null;
  /** T-714 §3: the stored `Last-Modified`, sent as If-Modified-Since. */
  readonly lastModified?: string | null;
  /** T-714 §3.1: hash of the last listing, so an unchanged 200 counts as unchanged. */
  readonly listingHash?: string | null;
  /** T-714 §3.2: the board's current refresh interval, seconds. Default 1 h. */
  readonly refreshIntervalS?: number;
  /** T-714 §4: the detail sweep bucket (0-6) due on this refresh, or null when none is due. */
  readonly sweepBucket?: number | null;
  /** T-714 §3.2: the board has an open job someone wants (demand floor, 6 h). */
  readonly hasDemand?: boolean;
  /**
   * A job on the board is waiting for a second complete listing before it closes (T-706). The
   * refresh then lists without validators and never skips an unchanged listing, so the closure
   * check runs.
   */
  readonly closurePending?: boolean;
  /** T-950 §D5: the board was paused and this claim is its review (a clean answer resumes it). */
  readonly reviewing?: boolean;
}

export interface RawPosting {
  readonly externalId: string;
  readonly url: string;
  readonly payload: unknown;
}

export interface ListResult {
  readonly notModified: boolean;
  readonly postings: readonly RawPosting[];
  /**
   * T-950 §D3, read whole: absent or true means `postings` is every posting on the board. A
   * connector that pages sets it false when it stopped at its page cap with more still to read.
   * Such a listing is stored, but no job is closed on it. A page that fails partway is never a
   * short listing: `list()` throws and the refresh fails.
   */
  readonly complete?: boolean;
  /**
   * T-822: list entries that do not have the shape the connector reads. They are set aside, the
   * rest of the listing is stored, and each still counts as present on the board.
   */
  readonly rejected?: readonly RejectedEntry[];
  readonly etag?: string;
  readonly lastModified?: string;
}

/** A list entry the connector could not read (T-822). It carries no posting text. */
export interface RejectedEntry {
  /** The entry's id, when that much could still be read. */
  readonly externalId?: string;
  /** Where in the entry the first problem is, as a field path of the connector's own schema. */
  readonly path: string;
  /** Hash of the entry as served, so a corrected entry changes the listing hash. */
  readonly hash: string;
}

export interface DiscoveryClient {
  fetch(req: FetchRequest, signal?: AbortSignal): Promise<FetchResult>;
  /** When the refresh this client serves runs out, on the limiter's clock (T-823). */
  readonly deadlineAtMs?: number | undefined;
}

export interface SourceConnector {
  readonly source: SourceDefinition;
  /** ATS kind this connector serves (company_boards.ats). */
  readonly ats: string;
  /** `api` for documented public APIs; `crawl` checks robots.txt before every fetch. */
  readonly mode: 'api' | 'crawl';
  list(board: BoardRef, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult>;
  /** Detail fetch when list returns summaries only. */
  fetchDetail?(
    posting: RawPosting,
    client: DiscoveryClient,
    signal?: AbortSignal,
  ): Promise<RawPosting>;
  /**
   * T-821 D7: the detail call as its own unit of work. A connector that has one is stored from its
   * list entry first, and its postings' details are read afterwards from the queue.
   */
  readonly detail?: ConnectorDetail;
  /** Pure: no I/O. */
  normalize(posting: RawPosting, board: BoardRef): NormalizedJob;
  /**
   * Pure: the hiring system's own https page for the posting, used when the employer's careers
   * link cannot be stored (T-822). Null when the system has none.
   */
  postingUrl?(posting: RawPosting, board: BoardRef): string | null;
  /** Pure: the application form, for ATSs whose API returns it (Greenhouse `questions=true`). */
  formSchema?(posting: RawPosting): FormSchema | null;
  /**
   * Pure: the vendor's own application-form JSON, unconverted, for the ATS adapter to turn into the
   * fill engine's schema (the workers store it in `form_schemas`; T-408 §5). Null when the posting
   * carries none.
   */
  formDetail?(posting: RawPosting): FormDetail | null;
}

export type { FormDetail };

/** T-821 D7: a connector's detail call as its own unit of work (see detail.ts). */
export interface ConnectorDetail {
  readonly adds: readonly DetailAdds[];
  /** Pure: no I/O. */
  ref(posting: RawPosting, board: BoardRef): DetailRef;
  /** `gone` on a 404 or 410: the posting closed between the list and the detail. */
  fetch(
    ref: DetailRef,
    client: DiscoveryClient,
    signal?: AbortSignal,
  ): Promise<PostingDetail | 'gone'>;
}

/** Room for the places a posting may name (LOCATIONS_KEPT of them), joined. */
export const LOCATION_MAX = 2_000;

const httpsUrl = z.url({ protocol: /^https$/ }).max(2048);

export const NormalizedJobSchema = z
  .object({
    externalId: z.string().min(1).max(200),
    canonicalUrl: httpsUrl,
    applyUrl: httpsUrl.optional(),
    title: z.string().min(1).max(300),
    // T-830: every place of a posting, joined by `; ` (joinLocations); the rules split it again.
    location: z.string().max(LOCATION_MAX).optional(),
    /** T-830: the type the hiring system states; a posting that states none leaves it out. */
    employmentType: EmploymentTypeSchema.optional(),
    remoteType: z.enum(['onsite', 'hybrid', 'remote']).optional(),
    // T-830: figures as the posting states them, in `payPeriod` (a year when absent). Whole units
    // for a year; up to cents for an hour or a month. The store converts to a yearly value.
    compMin: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    compMax: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    payPeriod: z.enum(['year', 'month', 'hour']).optional(),
    compCurrency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    descriptionText: z.string().max(100_000).optional(),
    postedAt: z.date().optional(),
  })
  .strict()
  .refine((j) => payFiguresFit(j), { path: ['compMin'], error: 'pay figures do not fit' });
export type NormalizedJob = z.infer<typeof NormalizedJobSchema>;

/** A yearly figure is whole; an hourly or monthly one has at most two decimals. */
export function payFiguresFit(j: {
  readonly compMin?: number | undefined;
  readonly compMax?: number | undefined;
  readonly payPeriod?: 'year' | 'month' | 'hour' | undefined;
}): boolean {
  const whole = j.payPeriod === undefined || j.payPeriod === 'year';
  return [j.compMin, j.compMax].every(
    (v) =>
      v === undefined ||
      (whole ? Number.isInteger(v) : Math.abs(v * 100 - Math.round(v * 100)) < 1e-6),
  );
}

export interface JobRecord extends NormalizedJob {
  /**
   * T-821: set on a record built from the list entry of a connector with a detail: the columns the
   * detail owns. The store keeps those columns on a posting it already has.
   */
  readonly detailAdds?: readonly DetailAdds[];
  readonly sourceKey: string;
  readonly boardId: string;
  readonly termsFlags: TermsFlags;
  /** T-714 §4: hash of the list entry this record was built from. */
  readonly listingHash?: string;
  /** The vendor form payload, when the connector has one for this posting. */
  readonly formDetail?: FormDetail;
}

/** Validates a connector's output and stamps the source's terms flags on it. */
export function toJobRecord(
  connector: SourceConnector,
  posting: RawPosting,
  board: BoardRef,
  listingHash?: string,
): JobRecord {
  const job = NormalizedJobSchema.parse(connector.normalize(posting, board));
  return stampJobRecord(connector, job, posting, board, listingHash);
}

/** A form that cannot be read leaves the job without one; it never costs the posting (T-822). */
function formDetailOf(connector: SourceConnector, posting: RawPosting): FormDetail | null {
  try {
    return connector.formDetail?.(posting) ?? null;
  } catch {
    return null;
  }
}

/** Stamps a validated job with its source, board and terms flags (AC 3 of T-301). */
export function stampJobRecord(
  connector: SourceConnector,
  job: NormalizedJob,
  posting: RawPosting,
  board: BoardRef,
  listingHash?: string,
): JobRecord {
  const formDetail = formDetailOf(connector, posting);
  return {
    ...job,
    sourceKey: connector.source.key,
    boardId: board.id,
    termsFlags: connector.source.terms,
    ...(listingHash === undefined ? {} : { listingHash }),
    ...(formDetail === null ? {} : { formDetail }),
  };
}

export class ConnectorRegistry {
  private readonly byAts = new Map<string, SourceConnector>();

  constructor(connectors: readonly SourceConnector[]) {
    const keys = new Set<string>();
    for (const c of connectors) {
      const terms = TermsFlagsSchema.parse(c.source.terms);
      if (terms.source !== c.source.key) {
        throw new Error(`terms flags of ${c.source.key} name source ${terms.source}`);
      }
      if (c.source.licenceNote.trim() === '') {
        throw new Error(`source ${c.source.key} has no licence note (ADR-0010)`);
      }
      if (keys.has(c.source.key) || this.byAts.has(c.ats)) {
        throw new Error(`duplicate connector ${c.source.key}/${c.ats}`);
      }
      keys.add(c.source.key);
      this.byAts.set(c.ats, c);
    }
  }

  forAts(ats: string): SourceConnector | undefined {
    return this.byAts.get(ats);
  }

  sources(): SourceDefinition[] {
    return [...this.byAts.values()].map((c) => c.source);
  }
}

/** robots.txt disallows a path (T-950 §D5): the pause is host-wide when the path is the site root. */
export class RobotsDisallowed extends FetchPolicyError {
  constructor(readonly path: string) {
    super('robots_disallowed', 'robots.txt disallows the request');
    this.name = 'RobotsDisallowed';
  }
}

/**
 * The client a connector gets: polite fetcher, plus robots.txt when it crawls. */
export function discoveryClient(
  fetcher: Fetcher,
  mode: SourceConnector['mode'],
  robots: RobotsCache,
  deadlineAtMs?: number,
): DiscoveryClient {
  return {
    deadlineAtMs,
    async fetch(req, signal) {
      // T-823: the robots.txt request gets the refresh's signal and deadline, like the request itself.
      const wait = { signal, deadlineAtMs: req.deadlineAtMs ?? deadlineAtMs };
      if (mode === 'crawl' && !(await robots.isAllowed(new URL(req.url), wait))) {
        throw new RobotsDisallowed(new URL(req.url).pathname);
      }
      const res = await fetcher(req, signal);
      // T-950 §D5: a bot check is never retried, argued with or worked around: the board pauses.
      const challenge = crawlChallengeOf(res);
      if (challenge !== null) throw new CrawlChallengeError(challenge.vendor);
      return res;
    },
  };
}
