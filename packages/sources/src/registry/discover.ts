/**
 * JSON-LD JobPosting crawler (T-304). Reads one company career page, checks robots.txt first,
 * and reports (a) boards on known ATS hosts it links to or that JobPosting markup points at and
 * (b) whether the page itself carries JobPosting markup. Crawl mode: never follows more than the
 * page it was given, never executes scripts, never fetches an aggregator.
 */
import type { Fetcher } from '../core/fetcher.js';
import { FetchPolicyError } from '../core/net-policy.js';
import type { RobotsCache } from '../core/robots.js';
import { boardFromUrl, type AtsBoard } from './boards.js';
import { jobPostings, jsonLdBlocks, linkTargets } from './html.js';
import { sourceOf, type SourceIdentity } from './identity.js';

export type PageDiscovery =
  | {
      readonly kind: 'ok';
      readonly boards: readonly AtsBoard[];
      /** T-971: every hiring-system board the page links to, on any of the six systems. */
      readonly sources: readonly SourceIdentity[];
      /** The page that was read, after redirects. */
      readonly pageUrl: string;
      readonly jobPostingCount: number;
      readonly organization?: string | undefined;
    }
  | { readonly kind: 'disallowed' }
  /** The page, or where it redirects, is on a host this runtime never fetches. */
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'not_html' }
  | { readonly kind: 'unreachable' };

export interface DiscoverDeps {
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
}

const MAX_BOARDS = 20;

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, 200) : undefined;
}

function orgName(posting: Record<string, unknown>): string | undefined {
  const org = posting['hiringOrganization'];
  if (typeof org === 'string') return str(org);
  return typeof org === 'object' && org !== null
    ? str((org as Record<string, unknown>)['name'])
    : undefined;
}

export function extractFromHtml(
  html: string,
  pageUrl: string,
): Extract<PageDiscovery, { kind: 'ok' }> {
  const postings = jobPostings(jsonLdBlocks(html));
  const candidates = [...linkTargets(html)];
  for (const p of postings) {
    for (const key of ['url', 'directApply', 'sameAs']) {
      const v = str(p[key]);
      if (v) candidates.push(v);
    }
  }
  const found = new Map<string, AtsBoard>();
  const sources = new Map<string, SourceIdentity>();
  for (const c of candidates) {
    let abs: string;
    try {
      abs = new URL(c, pageUrl).href;
    } catch {
      continue;
    }
    const source = sourceOf(abs);
    if (source?.kind !== 'ats') continue;
    if (!sources.has(source.key) && sources.size < MAX_BOARDS) sources.set(source.key, source);
    const b = boardFromUrl(abs);
    if (b && !found.has(`${b.ats}/${b.slug}`) && found.size < MAX_BOARDS)
      found.set(`${b.ats}/${b.slug}`, b);
  }
  const organization = postings.map(orgName).find((n) => n !== undefined);
  return {
    kind: 'ok',
    boards: [...found.values()],
    sources: [...sources.values()],
    pageUrl,
    jobPostingCount: postings.length,
    organization,
  };
}

export async function discoverFromPage(
  deps: DiscoverDeps,
  pageUrl: string,
): Promise<PageDiscovery> {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return { kind: 'unreachable' };
  }
  if (url.protocol !== 'https:') return { kind: 'unreachable' };
  if (!(await deps.robots.isAllowed(url))) return { kind: 'disallowed' };
  try {
    const res = await deps.fetcher({ url: url.href, accept: 'text/html' });
    if (res.status < 200 || res.status >= 300) return { kind: 'unreachable' };
    if (!(res.headers['content-type'] ?? '').toLowerCase().includes('html'))
      return { kind: 'not_html' };
    return extractFromHtml(res.body.toString('utf8'), res.url);
  } catch (err) {
    if (err instanceof FetchPolicyError && err.code === 'host_not_allowed')
      return { kind: 'forbidden' };
    return { kind: 'unreachable' };
  }
}
