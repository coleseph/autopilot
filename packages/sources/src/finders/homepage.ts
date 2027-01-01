/**
 * The homepage finder (T-971 D3). For one company domain it makes at most three requests:
 * robots.txt, the homepage, and one careers link on the same host. It proposes the hiring-system
 * boards those two pages link to, and the careers page itself when it carries JobPosting markup.
 * Scripts are never run and nothing else is followed. Every request is the crawler's own, with its
 * User-Agent and under robots.txt, the homepage included.
 */
import type { Fetcher } from '../core/fetcher.js';
import type { RobotsCache } from '../core/robots.js';
import { discoverFromPage } from '../registry/discover.js';
import { anchors, type Anchor } from '../registry/html.js';
import { sourceOf } from '../registry/identity.js';
import { evidenceOf, type FinderProposal } from './types.js';

export interface HomepageDeps {
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
}

/**
 * Words that mark a careers link, in English, German, French and Spanish. Matched against the
 * link's text as a whole phrase, and against the segments of its path.
 */
export const CAREERS_TEXTS: readonly string[] = Object.freeze([
  'careers',
  'career',
  'jobs',
  'join us',
  'work with us',
  'karriere',
  'stellenangebote',
  'offene stellen',
  'carrières',
  'carrieres',
  'emplois',
  'recrutement',
  'nous rejoindre',
  'rejoignez-nous',
  'empleo',
  'empleos',
  'trabaja con nosotros',
  'únete',
]);
export const CAREERS_PATHS: readonly string[] = Object.freeze([
  'careers',
  'career',
  'jobs',
  'join-us',
  'work-with-us',
  'karriere',
  'stellenangebote',
  'carrieres',
  'emplois',
  'recrutement',
  'nous-rejoindre',
  'empleo',
  'empleos',
  'trabaja-con-nosotros',
]);

const MAX_PROPOSALS = 20;
const PLAIN_HOST =
  /^(?=.{4,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

function isCareersLink(anchor: Anchor, url: URL): boolean {
  if (CAREERS_TEXTS.includes(anchor.text)) return true;
  const segments = url.pathname.toLowerCase().split('/');
  return segments.some((s) => CAREERS_PATHS.includes(s));
}

/** The first careers link of the page that stays on the page's own host, as an absolute address. */
export function careersLink(links: readonly Anchor[], pageUrl: string): string | undefined {
  const page = new URL(pageUrl);
  for (const a of links) {
    let url: URL;
    try {
      url = new URL(a.href, page);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.host !== page.host) continue;
    url.hash = '';
    if (url.href === page.href || !isCareersLink(a, url)) continue;
    return url.href;
  }
  return undefined;
}

/** The hiring-system boards a page's links name. */
function boardsLinked(links: readonly Anchor[], pageUrl: string): FinderProposal['source'][] {
  const found = new Map<string, FinderProposal['source']>();
  for (const a of links) {
    let abs: string;
    try {
      abs = new URL(a.href, pageUrl).href;
    } catch {
      continue;
    }
    const source = sourceOf(abs);
    if (source?.kind === 'ats' && found.size < MAX_PROPOSALS) found.set(source.key, source);
  }
  return [...found.values()];
}

/**
 * Looks at one company's site. `domain` is our own data (companies.domain), still treated as
 * untrusted: it must give a source key of its own before anything is fetched.
 */
export async function scanHomepage(
  deps: HomepageDeps,
  domain: string,
  signal?: AbortSignal,
): Promise<FinderProposal[]> {
  // A plain host name only: anything with a path, port, credentials or other characters is refused
  // before an address is built from it, so no part of it can steer the request.
  if (!PLAIN_HOST.test(domain)) return [];
  const home = sourceOf(`https://${domain}/`);
  if (home?.kind !== 'site') return [];
  const homeUrl = new URL(home.url);
  if (!(await deps.robots.isAllowed(homeUrl, { signal }))) return [];
  const res = await deps.fetcher({ url: homeUrl.href, accept: 'text/html' }, signal);
  if (res.status < 200 || res.status >= 300) return [];
  if (!(res.headers['content-type'] ?? '').toLowerCase().includes('html')) return [];
  // A homepage that redirects to another site is that site's page, not this company's.
  const landed = sourceOf(res.url);
  if (landed?.kind !== 'site' || landed.key !== home.key) return [];
  // The page we were sent to (say `www.`) has a robots.txt of its own: what it closes is not used.
  if (res.url !== homeUrl.href && !(await deps.robots.isAllowed(new URL(res.url), { signal })))
    return [];
  const links = anchors(res.body.toString('utf8'));
  const seen = evidenceOf(res.url);
  const out = new Map<string, FinderProposal>();
  for (const source of boardsLinked(links, res.url)) {
    out.set(source.key, { source, evidenceUrl: seen, companyHint: home.host });
  }
  const careers = careersLink(links, res.url);
  if (careers === undefined) return [...out.values()];
  const page = await discoverFromPage(deps, careers);
  if (page.kind !== 'ok') return [...out.values()];
  const at = evidenceOf(page.pageUrl);
  for (const source of page.sources) {
    if (!out.has(source.key) && out.size < MAX_PROPOSALS)
      out.set(source.key, { source, evidenceUrl: at, companyHint: home.host });
  }
  const site = sourceOf(page.pageUrl);
  if (page.jobPostingCount > 0 && site?.kind === 'site' && site.key === home.key) {
    out.set(site.key, { source: site, evidenceUrl: at, companyHint: home.host });
  }
  return [...out.values()];
}
