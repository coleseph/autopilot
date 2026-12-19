/**
 * Board health probes (T-304). One conditional GET against the ATS's documented public board API,
 * through the shared polite fetcher, so per-host limits hold across all boards and users (AB-04).
 */
import type { Fetcher } from '../core/fetcher.js';

export type HealthOutcome =
  | { readonly kind: 'ok'; readonly etag?: string | undefined }
  | { readonly kind: 'not_modified' }
  /** 404/410: the board no longer exists. Conclusive after a few repeats. */
  | { readonly kind: 'gone' }
  /** Throttled, 5xx, or the request failed: says nothing about the board itself. */
  | { readonly kind: 'error'; readonly reason: string };

export const RETIRE_AFTER_GONE = 3;
export const RETIRE_AFTER_ERRORS = 20;

export function probeUrl(ats: string, slug: string): string | undefined {
  const s = encodeURIComponent(slug);
  switch (ats) {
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
    return { kind: 'error', reason: err instanceof Error ? err.name : 'error' };
  }
}
