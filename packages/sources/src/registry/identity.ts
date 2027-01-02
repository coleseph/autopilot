/**
 * The identity of a job source (T-971 D1). One source has exactly one key, however its address is
 * written: `ats:<system>:<slug>` for a board on a hiring system, `site:<host>` for a company's own
 * careers site. Pure: nothing here fetches.
 *
 * `sourceOf` reads a key from an address a finder, a user or an import saw. `boardSourceKey` is the
 * key of a registry row and mirrors the database function `app_source_key`, which fills
 * `company_boards.source_key` on every insert (apps/workers/src/registry/source-key.int.test.ts
 * proves the two agree). An address that is not a source has no key: LinkedIn, Indeed, Glassdoor and
 * other job boards, anything that is not plain https on the default port, an IP address, a name the
 * fetch policy refuses, and a hiring-system address that names no board.
 */
import { domainToUnicode } from 'node:url';
import { assertFetchableUrl } from '../core/net-policy.js';
import { registrableDomain } from '../core/registrable.js';
import { aggregatorSite } from '../core/resolver.js';
import { SLUG } from './types.js';

/** The hiring systems a board key can name: the ones with a reader in packages/sources/src/ats. */
export const SOURCE_SYSTEMS = [
  'greenhouse',
  'lever',
  'ashby',
  'smartrecruiters',
  'workable',
  'recruitee',
  'teamtailor',
] as const;
export type SourceSystem = (typeof SOURCE_SYSTEMS)[number];

export type SourceIdentity =
  | {
      readonly kind: 'ats';
      readonly key: string;
      readonly ats: SourceSystem;
      readonly slug: string;
      /** T-830 AC 4: `eu` for a board on a vendor's EU instance (Lever), which has its own key and host. */
      readonly region?: 'eu';
      /** The one address the key is stored and shown with. */
      readonly url: string;
    }
  | { readonly kind: 'site'; readonly key: string; readonly host: string; readonly url: string };

/** Longer addresses are refused unread: no board address needs more. */
export const MAX_SOURCE_URL = 2048;

export function isSourceSystem(ats: string): ats is SourceSystem {
  return (SOURCE_SYSTEMS as readonly string[]).includes(ats);
}

/** Registrable domains of the hiring systems: a host on one is a board or nothing, never a site. */
const SYSTEM_DOMAINS: ReadonlySet<string> = new Set([
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'smartrecruiters.com',
  'workable.com',
  'recruitee.com',
  'teamtailor.com',
]);

/**
 * Job boards and aggregators beyond the three of ADR-0011: the feeds we read through their own
 * readers (packages/sources/src/aggregators) and the large boards that repost other employers'
 * jobs. A page on one of them is never a company's own careers site.
 */
const JOB_BOARD_DOMAINS: ReadonlySet<string> = new Set([
  'themuse.com',
  'arbeitnow.com',
  'usajobs.gov',
  'ycombinator.com',
  'algolia.com',
  'ziprecruiter.com',
  'simplyhired.com',
  'careerbuilder.com',
  'monster.com',
  'dice.com',
  'jooble.org',
  'careerjet.com',
  'wellfound.com',
  'builtin.com',
]);
/** Boards with one site per country (adzuna.co.uk, adzuna.de): matched as a label, like ADR-0011's. */
const JOB_BOARD_LABELS: readonly string[] = ['adzuna'];

/** Hosts of the system itself under its own domain, never a company's. */
const RECRUITEE_RESERVED: ReadonlySet<string> = new Set([
  'www',
  'api',
  'app',
  'auth',
  'careers',
  'docs',
  'help',
  'support',
  'blog',
  'status',
]);

/** A first path segment that is a file of the host itself, never a board's name. */
const SITE_FILE = /\.(txt|xml|ico|json|js|css|png|svg|html?|php|aspx?)$/i;

/** Teamtailor's own hosts, and the regions a company's host may sit under (`<co>.na.teamtailor.com`). */
const TEAMTAILOR_RESERVED: ReadonlySet<string> = new Set([
  ...RECRUITEE_RESERVED,
  'career',
  'jobs',
  'na',
  'eu',
  'au',
  'partner',
  'tt',
]);

/** A Recruitee or Teamtailor slug is one host label. */
const HOST_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function slugFromPath(
  host: string,
  url: URL,
): { ats: SourceSystem; slug: string; region?: 'eu' } | null {
  const p = url.pathname.split('/').filter((s) => s !== '');
  const first = p[0] ?? '';
  switch (host) {
    case 'boards.greenhouse.io':
    case 'job-boards.greenhouse.io':
    case 'boards.eu.greenhouse.io':
    case 'job-boards.eu.greenhouse.io':
      if (first === 'embed') return { ats: 'greenhouse', slug: url.searchParams.get('for') ?? '' };
      return first === 'v1' ? null : { ats: 'greenhouse', slug: first };
    case 'boards-api.greenhouse.io':
      return first === 'v1' && p[1] === 'boards' ? { ats: 'greenhouse', slug: p[2] ?? '' } : null;
    case 'jobs.lever.co':
      return { ats: 'lever', slug: first };
    case 'jobs.eu.lever.co':
      return { ats: 'lever', slug: first, region: 'eu' };
    case 'api.lever.co':
      return first === 'v0' && p[1] === 'postings' ? { ats: 'lever', slug: p[2] ?? '' } : null;
    case 'api.eu.lever.co':
      return first === 'v0' && p[1] === 'postings'
        ? { ats: 'lever', slug: p[2] ?? '', region: 'eu' }
        : null;
    case 'jobs.ashbyhq.com':
      return { ats: 'ashby', slug: first };
    case 'api.ashbyhq.com':
      return first === 'posting-api' && p[1] === 'job-board'
        ? { ats: 'ashby', slug: p[2] ?? '' }
        : null;
    case 'jobs.smartrecruiters.com':
    case 'careers.smartrecruiters.com':
      return { ats: 'smartrecruiters', slug: first };
    case 'api.smartrecruiters.com':
      return first === 'v1' && p[1] === 'companies'
        ? { ats: 'smartrecruiters', slug: p[2] ?? '' }
        : null;
    case 'apply.workable.com': {
      if (first !== 'api') return { ats: 'workable', slug: first };
      const at = p.indexOf('accounts');
      return at >= 2 && at <= 3 ? { ats: 'workable', slug: p[at + 1] ?? '' } : null;
    }
    default:
      return null;
  }
}

type HostSystem = 'recruitee' | 'teamtailor';
const BOARD_BASE: Readonly<Record<Exclude<SourceSystem, HostSystem>, string>> = Object.freeze({
  greenhouse: 'https://job-boards.greenhouse.io',
  lever: 'https://jobs.lever.co',
  ashby: 'https://jobs.ashbyhq.com',
  smartrecruiters: 'https://jobs.smartrecruiters.com',
  workable: 'https://apply.workable.com',
});

/** The address a board key is stored with. */
export function boardUrlOf(ats: SourceSystem, slug: string, region?: 'eu'): string {
  if (ats === 'lever' && region === 'eu') return `https://jobs.eu.lever.co/${slug}`;
  if (ats === 'recruitee' || ats === 'teamtailor') return `https://${slug}.${ats}.com`;
  return `${BOARD_BASE[ats]}/${slug}`;
}

function atsIdentity(ats: SourceSystem, slugRaw: string, region?: 'eu'): SourceIdentity | null {
  if (!SLUG.test(slugRaw)) return null;
  // Ashby slugs are case-sensitive; every other system's are not (today's boardFromUrl rule).
  const slug = ats === 'ashby' ? slugRaw : slugRaw.toLowerCase();
  if (ats === 'recruitee' && (!HOST_LABEL.test(slug) || RECRUITEE_RESERVED.has(slug))) return null;
  if (ats === 'teamtailor' && (!HOST_LABEL.test(slug) || TEAMTAILOR_RESERVED.has(slug)))
    return null;
  const eu = region === 'eu' ? { region } : {};
  return {
    kind: 'ats',
    key: region === 'eu' ? `ats:${ats}:eu:${slug}` : `ats:${ats}:${slug}`,
    ats,
    slug,
    ...eu,
    url: boardUrlOf(ats, slug, region),
  };
}

function onSystemHost(host: string, url: URL): SourceIdentity | null {
  for (const ats of ['recruitee', 'teamtailor'] as const) {
    if (!host.endsWith(`.${ats}.com`)) continue;
    // One label before the domain. A Teamtailor host in a region (`acme.na.teamtailor.com`) is
    // not read: the reader asks `<co>.teamtailor.com` only, so such a board is nothing here.
    const labels = host.split('.');
    return labels.length === 3 ? atsIdentity(ats, labels[0] ?? '') : null;
  }
  const found = slugFromPath(host, url);
  // A file every host serves (robots.txt, sitemap.xml, favicon.ico) is not a board.
  if (found === null || SITE_FILE.test(found.slug)) return null;
  return atsIdentity(found.ats, found.slug, found.region);
}

function isJobBoard(host: string, domain: string): boolean {
  if (aggregatorSite(host) !== undefined || JOB_BOARD_DOMAINS.has(domain)) return true;
  const labels = host.split('.');
  return JOB_BOARD_LABELS.some((l) => labels.includes(l));
}

/**
 * The source an address belongs to, or null when it is not a source. The same board gives the same
 * key from its board page, a posting under it, its embed address and its public API address.
 */
export function sourceOf(input: string): SourceIdentity | null {
  if (input.length > MAX_SOURCE_URL) return null;
  let url: URL;
  try {
    // https on the default port, a DNS name, no credentials, no internal name (TM-DSC-01).
    url = assertFetchableUrl(input.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  // A name that only looks like another in some script is not trusted to be what it shows.
  if (host.split('.').some((l) => l.startsWith('xn--')) || domainToUnicode(host) !== host) {
    return null;
  }
  const domain = registrableDomain(host);
  if (domain === null || isJobBoard(host, domain)) return null;
  if (SYSTEM_DOMAINS.has(domain)) return onSystemHost(host, url);
  const site = host.replace(/^www\./, '');
  return site.includes('.')
    ? { kind: 'site', key: `site:${site}`, host: site, url: `https://${site}/` }
    : null;
}

/** T-971 D1: the one key of the source at `url`, or null. */
export function sourceKeyOf(url: string): string | null {
  return sourceOf(url)?.key ?? null;
}

/** A stored Lever address on the EU instance. */
const EU_LEVER_URL = /^https?:\/\/(?:jobs|api)\.eu\.lever\.co(?:[/:?#]|$)/i;
const URL_HOST = /^https?:\/\/(?:[^/?#@]*@)?([^/:?#]+)/;

/**
 * The key of a registry row, the same mapping as the database's `app_source_key(ats, slug, url)`:
 * a hiring-system board by system and slug, a careers page (`jsonld`) by the host of its address
 * (its slug when it has none), and a feed reader, which is not a board, by its own name.
 */
export function boardSourceKey(board: {
  readonly ats: string;
  readonly slug: string;
  readonly url?: string | null | undefined;
}): string {
  const { ats, slug } = board;
  if (isSourceSystem(ats)) {
    const name = ats === 'ashby' ? slug : slug.toLowerCase();
    // T-830 AC 4: the same slug on Lever's EU instance is another board.
    const eu = ats === 'lever' && EU_LEVER_URL.test(board.url ?? '') ? 'eu:' : '';
    return `ats:${ats}:${eu}${name}`;
  }
  if (ats === 'jsonld') {
    const host = (URL_HOST.exec(board.url ?? '')?.[1] ?? slug).toLowerCase();
    return `site:${host.replace(/^www\./, '')}`;
  }
  return `feed:${ats}:${slug}`;
}
