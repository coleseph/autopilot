/**
 * Board health probes (T-304). One conditional GET against the ATS's documented public board API,
 * through the shared polite fetcher, so per-host limits hold across all boards and users (AB-04).
 */
import { assertHostLabel, assertSlug } from '../ats/common.js';
import type { Fetcher } from '../core/fetcher.js';
import { FetchPolicyError } from '../core/net-policy.js';

export type HealthOutcome =
  | { readonly kind: 'ok'; readonly etag?: string | undefined }
  | { readonly kind: 'not_modified' }
  /** 404/410: the board no longer exists. Conclusive after a few repeats. */
  | { readonly kind: 'gone' }
  /** Throttled, 5xx, or the request failed: says nothing about the board itself. */
  | { readonly kind: 'error'; readonly reason: string };

export const RETIRE_AFTER_GONE = 3;
export const RETIRE_AFTER_ERRORS = 20;

/**
 * The probe address of a board, for every connector (T-829). Recruitee boards are a host of their
 * own, so a company that does not exist has no DNS answer (read as gone below). SmartRecruiters
 * answers 200 with no postings for an unknown company, so it can only show that the system is up.
 */
export function probeUrl(ats: string, slug: string): string | undefined {
  try {
    return probeUrlOf(ats, slug);
  } catch {
    return undefined; // a slug the connector would refuse is never put in an address
  }
}

function probeUrlOf(ats: string, slug: string): string | undefined {
  const s = encodeURIComponent(slug);
  switch (ats) {
    case 'recruitee':
      return `https://${assertHostLabel(slug)}.recruitee.com/api/offers/`;
    case 'smartrecruiters':
      return `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(assertSlug(slug))}/postings?limit=1`;
    case 'workable':
      return `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(assertSlug(slug))}`;
    case 'greenhouse':
      return `https://boards-api.greenhouse.io/v1/boards/${s}`;
    case 'lever':
      return `https://api.lever.co/v0/postings/${s}?mode=json&limit=1`;
    case 'ashby':
      return `https://api.ashbyhq.com/posting-api/job-board/${s}`;
    default:
      return undefined;
  }
}

function noSuchHost(err: unknown): boolean {
  if (err instanceof FetchPolicyError) return err.code === 'dns_no_answer';
  return err instanceof Error && (err as { code?: unknown }).code === 'ENOTFOUND';
}

export async function probeBoard(
  fetcher: Fetcher,
  board: { readonly ats: string; readonly slug: string; readonly etag?: string | null },
  signal?: AbortSignal,
): Promise<HealthOutcome | { readonly kind: 'unsupported' }> {
  const url = probeUrl(board.ats, board.slug);
  if (!url) return { kind: 'unsupported' };
  try {
    const res = await fetcher(
      { url, accept: 'application/json', ...(board.etag ? { etag: board.etag } : {}) },
      signal,
    );
    if (res.notModified || res.status === 304) return { kind: 'not_modified' };
    if (res.status >= 200 && res.status < 300) return { kind: 'ok', etag: res.etag };
    if (res.status === 404 || res.status === 410) return { kind: 'gone' };
    return { kind: 'error', reason: `status_${String(res.status)}` };
  } catch (err) {
    // A Recruitee company that does not exist has no host: the same fact as a 404 elsewhere. Only a
    // definite "no such name" counts: `dns.lookup` (the system resolver) answers ENOTFOUND for a name
    // or address that does not exist, and a resolver that returns nothing gives `dns_no_answer`. A
    // temporary failure (EAI_AGAIN, a timeout) is a different code and stays an error.
    if (board.ats === 'recruitee' && noSuchHost(err)) return { kind: 'gone' };
    return { kind: 'error', reason: err instanceof Error ? err.name : 'error' };
  }
}
