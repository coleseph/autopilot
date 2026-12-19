/**
 * Source connector contract (T-301). A connector lists a board, optionally
 * fetches each posting's detail, and normalizes a raw posting into a job record.
 * Connectors never open sockets themselves: they get a DiscoveryClient, which is
 * the SSRF-safe, host-limited fetcher plus robots.txt for crawl-mode sources.
 * Every job record leaves here stamped with its source's terms flags (AC 3).
 */
import { TermsFlagsSchema, type TermsFlags } from '@autopilot/contracts';
import { z } from 'zod';
import type { FormSchema } from '../ats/form-schema.js';
import type { Fetcher, FetchRequest, FetchResult } from './fetcher.js';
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
}

export interface RawPosting {
  readonly externalId: string;
  readonly url: string;
  readonly payload: unknown;
}

export interface ListResult {
  readonly notModified: boolean;
  readonly postings: readonly RawPosting[];
  readonly etag?: string;
}

export interface DiscoveryClient {
  fetch(req: FetchRequest, signal?: AbortSignal): Promise<FetchResult>;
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
  /** Pure: no I/O. */
  normalize(posting: RawPosting, board: BoardRef): NormalizedJob;
  /** Pure: the application form, for ATSs whose API returns it (Greenhouse `questions=true`). */
  formSchema?(posting: RawPosting): FormSchema | null;
}

const httpsUrl = z.url({ protocol: /^https$/ }).max(2048);

export const NormalizedJobSchema = z
  .object({
    externalId: z.string().min(1).max(200),
    canonicalUrl: httpsUrl,
    applyUrl: httpsUrl.optional(),
    title: z.string().min(1).max(300),
    location: z.string().max(300).optional(),
    remoteType: z.enum(['onsite', 'hybrid', 'remote']).optional(),
    compMin: z.number().int().nonnegative().optional(),
    compMax: z.number().int().nonnegative().optional(),
    compCurrency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    descriptionText: z.string().max(100_000).optional(),
    postedAt: z.date().optional(),
  })
  .strict();
export type NormalizedJob = z.infer<typeof NormalizedJobSchema>;

export interface JobRecord extends NormalizedJob {
  readonly sourceKey: string;
  readonly boardId: string;
  readonly termsFlags: TermsFlags;
}

/** Validates a connector's output and stamps the source's terms flags on it. */
export function toJobRecord(
  connector: SourceConnector,
  posting: RawPosting,
  board: BoardRef,
): JobRecord {
  const job = NormalizedJobSchema.parse(connector.normalize(posting, board));
  return {
    ...job,
    sourceKey: connector.source.key,
    boardId: board.id,
    termsFlags: connector.source.terms,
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

/** The client a connector gets: polite fetcher, plus robots.txt when it crawls. */
export function discoveryClient(
  fetcher: Fetcher,
  mode: SourceConnector['mode'],
  robots: RobotsCache,
): DiscoveryClient {
  return {
    async fetch(req, signal) {
      if (mode === 'crawl' && !(await robots.isAllowed(new URL(req.url)))) {
        throw new FetchPolicyError('robots_disallowed', `robots.txt disallows ${req.url}`);
      }
      return fetcher(req, signal);
    },
  };
}
