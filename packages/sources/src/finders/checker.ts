/**
 * The checker (T-971 D4): the steps a candidate passes before it may become a board, cheapest
 * first, stopping at the first that fails. It reads a candidate's listing once, counts it and keeps
 * only a fingerprint of titles and places: nothing here can write a posting, because nothing here
 * is given a place to write one. A bot check is an answer, never something to get around.
 */
import { isBannedTermsHost } from '@autopilot/contracts';
import { ConnectorError } from '../ats/common.js';
import { CrawlChallengeError } from '../core/challenge.js';
import {
  discoveryClient,
  RobotsDisallowed,
  type BoardRef,
  type ConnectorRegistry,
  type SourceConnector,
} from '../core/connector.js';
import type { Fetcher } from '../core/fetcher.js';
import { HostBudgetExhausted, HostBudgetUnavailable } from '../core/host-budget.js';
import { parseRobots, ROBOTS_MAX_BYTES, type RobotsCache } from '../core/robots.js';
import { sourceOf, type SourceIdentity } from '../registry/identity.js';

/** Why a candidate is turned down for good (for 90 days; D5). */
export const CHECK_REJECT_REASONS = [
  'forbidden_host',
  'terms',
  'robots_disallowed',
  'robots_unreadable',
  'not_live',
  'no_jobs',
  'bot_check',
  'unsupported',
] as const;
export type CheckRejectReason = (typeof CHECK_REJECT_REASONS)[number];

/** Reasons that may pass by themselves: the candidate is tried again before it is turned down. */
export const CHECK_TRANSIENT_REASONS = ['robots_unreadable', 'not_live'] as const;
export type CheckTransientReason = (typeof CHECK_TRANSIENT_REASONS)[number];

/** Days until the next try after the first, second and third transient failure (D5). */
export const CHECK_RETRY_DAYS: readonly number[] = Object.freeze([1, 3, 7]);
/** A permanent rejection may be proposed again after this many days (D5). */
export const CHECK_REPROPOSE_DAYS = 90;
/** Candidates one checker run takes (D4). */
export const CHECK_BATCH = 50;
/** Two listings are one company's when this share of their jobs agree, on at least this many. */
export const SAME_JOBS_OVERLAP = 0.8;
export const SAME_JOBS_MIN = 3;

export type CheckVerdict =
  | { readonly kind: 'rejected'; readonly reason: CheckRejectReason }
  /** The step failed in a way that may pass: try again later (D5). */
  | { readonly kind: 'retry'; readonly reason: CheckTransientReason }
  /** Steps 1 to 4 passed. `jobs` is the fingerprint for step 5; no posting is kept. */
  | {
      readonly kind: 'live';
      readonly source: Extract<SourceIdentity, { kind: 'ats' }>;
      readonly jobs: ReadonlySet<string>;
    };

export interface CheckerDeps {
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
  readonly registry: ConnectorRegistry;
  /** The crawler's product token, to read robots.txt with. */
  readonly productToken: string;
}

const PLACEHOLDER_BOARD_ID = '00000000-0000-4000-8000-000000000000';
const MAX_FINGERPRINT_JOBS = 2000;

const squash = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** One job as the fingerprint sees it: its title and place, case and punctuation aside. */
export function jobPrint(title: string, location?: string | null): string {
  return `${squash(title)}|${squash(location ?? '')}`;
}

export function jobFingerprint(
  jobs: Iterable<{ readonly title: string; readonly location?: string | null | undefined }>,
): Set<string> {
  const out = new Set<string>();
  for (const j of jobs) {
    if (out.size >= MAX_FINGERPRINT_JOBS) break;
    const print = jobPrint(j.title, j.location);
    if (print !== '|') out.add(print);
  }
  return out;
}

/** D4 step 5: Jaccard overlap of 0.8 or more, on at least three jobs. */
export function sameJobs(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  let shared = 0;
  for (const print of a) if (b.has(print)) shared += 1;
  if (shared < SAME_JOBS_MIN) return false;
  return shared / (a.size + b.size - shared) >= SAME_JOBS_OVERLAP;
}

/** Step 1, no fetch: the key is still a source, its host is allowed, and a reader exists for it. */
export function policyCheck(
  registry: ConnectorRegistry,
  candidate: { readonly key: string; readonly url: string },
):
  | {
      readonly ok: true;
      readonly source: Extract<SourceIdentity, { kind: 'ats' }>;
      readonly connector: SourceConnector;
    }
  | { readonly ok: false; readonly reason: 'forbidden_host' | 'terms' | 'unsupported' } {
  if (!URL.canParse(candidate.url)) return { ok: false, reason: 'forbidden_host' };
  const host = new URL(candidate.url).hostname;
  if (isBannedTermsHost(host)) return { ok: false, reason: 'terms' };
  const source = sourceOf(candidate.url);
  // The rules may have changed since the candidate was proposed: it must give the same key today.
  if (source === null || source.key !== candidate.key)
    return { ok: false, reason: 'forbidden_host' };
  // A careers site of a company's own has no reader yet (T-972).
  if (source.kind !== 'ats') return { ok: false, reason: 'unsupported' };
  const connector = registry.forAts(source.ats);
  if (connector === undefined) return { ok: false, reason: 'unsupported' };
  return { ok: true, source, connector };
}

/**
 * Step 2 for a source we would crawl as pages: robots.txt read here, so a file that cannot be read
 * (transient) is told apart from one that says no. A missing file allows everything (RFC 9309).
 */
async function robotsCheck(
  deps: CheckerDeps,
  boardUrl: string,
  signal?: AbortSignal,
): Promise<'allowed' | 'robots_disallowed' | 'robots_unreadable'> {
  const url = new URL(boardUrl);
  let res;
  try {
    res = await deps.fetcher({ url: `${url.origin}/robots.txt`, accept: 'text/plain' }, signal);
  } catch (err) {
    if (budgetDown(err) || signal?.aborted === true) throw err;
    return 'robots_unreadable';
  }
  if (res.status >= 400 && res.status < 500) return 'allowed';
  if (res.status < 200 || res.status >= 300) return 'robots_unreadable';
  const type = (res.headers['content-type'] ?? '').toLowerCase();
  if (type !== '' && !type.startsWith('text/')) return 'robots_unreadable';
  const robots = parseRobots(
    res.body.subarray(0, ROBOTS_MAX_BYTES).toString('utf8'),
    deps.productToken,
  );
  return robots.isAllowed(`${url.pathname}${url.search}`) ? 'allowed' : 'robots_disallowed';
}

const budgetDown = (err: unknown): boolean =>
  err instanceof HostBudgetExhausted || err instanceof HostBudgetUnavailable;

function listFailure(err: unknown): CheckVerdict {
  // Never retried with other headers, never argued with (CLAUDE.md, T-950 D5).
  if (err instanceof CrawlChallengeError) return { kind: 'rejected', reason: 'bot_check' };
  if (err instanceof RobotsDisallowed) return { kind: 'rejected', reason: 'robots_disallowed' };
  if (err instanceof ConnectorError && (err.code === 'http_404' || err.code === 'http_410')) {
    return { kind: 'rejected', reason: 'not_live' };
  }
  // A timeout, a 5xx, a page we cannot read: it may pass.
  return { kind: 'retry', reason: 'not_live' };
}

/**
 * Steps 1 to 4 for one candidate. Throws only when the shared host budget is down or the run was
 * aborted: then nothing was learned about the candidate, and it keeps its place.
 */
export async function checkCandidate(
  deps: CheckerDeps,
  candidate: { readonly key: string; readonly url: string },
  signal?: AbortSignal,
): Promise<CheckVerdict> {
  const policy = policyCheck(deps.registry, candidate);
  if (!policy.ok) return { kind: 'rejected', reason: policy.reason };
  const { source, connector } = policy;
  if (connector.mode === 'crawl') {
    const robots = await robotsCheck(deps, source.url, signal);
    if (robots === 'robots_disallowed') return { kind: 'rejected', reason: robots };
    if (robots === 'robots_unreadable') return { kind: 'retry', reason: robots };
  }
  const board: BoardRef = {
    id: PLACEHOLDER_BOARD_ID,
    ats: source.ats,
    slug: source.slug,
    url: source.url,
    etag: null,
  };
  let prints: Set<string>;
  try {
    const listing = await connector.list(
      board,
      discoveryClient(deps.fetcher, connector.mode, deps.robots),
      signal,
    );
    if (listing.postings.length === 0) return { kind: 'rejected', reason: 'no_jobs' };
    prints = jobFingerprint(
      listing.postings.flatMap((p) => {
        try {
          return [connector.normalize(p, board)];
        } catch {
          return [];
        }
      }),
    );
  } catch (err) {
    if (budgetDown(err) || signal?.aborted === true) throw err;
    return listFailure(err);
  }
  return { kind: 'live', source, jobs: prints };
}
