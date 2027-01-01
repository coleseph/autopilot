/**
 * T-894 D2: confirming a board without staff (`domain_link`). A board counts as a company's own
 * when a company already in the registry has a domain, its name equals the board's name or slug,
 * and that company's own front page (or one careers page it links to, on the same registrable
 * domain) links to exactly this board, and the two pages together link to at most three boards.
 *
 * The address a user typed is never evidence: the walk always starts at `https://<domain>/`. Every
 * address a request ends at after redirects must be on the company's registrable domain. At most
 * three requests for each company and three companies tried; robots.txt is asked first; no script
 * runs. A refusal, an error or a bot check is "not confirmed" and is not retried in the same run.
 * Nothing here writes: the caller sets `confirmed_via` through `setBoardConfirmation`.
 */
import type { Fetcher } from '../core/fetcher.js';
import { crawlChallengeOf } from '../core/challenge.js';
import { registrableDomain } from '../core/registrable.js';
import type { RobotsCache } from '../core/robots.js';
import { boardFromUrl } from './boards.js';
import { linkTargets } from './html.js';

const DOMAIN_LINK_MAX_COMPANIES = 3;
const DOMAIN_LINK_MAX_BOARDS = 3;
const CAREERS_PATH = /(^|[/-])(careers?|jobs?|join|work-with-us|open-roles|openings)([/-]|$)/u;

export interface DomainLinkCompany {
  readonly id: string;
  /** `companies.domain`, written only by the import, never from a user's input. */
  readonly domain: string;
  readonly normalizedName: string;
}

export interface DomainLinkInput {
  readonly board: { readonly ats: string; readonly slug: string };
  /** The name the hiring system states for the board, if any. */
  readonly statedName?: string | null | undefined;
  /** Registry companies that may match; the check keeps those whose name fits, at most three. */
  readonly companies: readonly DomainLinkCompany[];
}

export type DomainLinkRefusal =
  | 'no_company'
  | 'no_link'
  | 'foreign_domain'
  | 'too_many_boards'
  | 'robots'
  | 'bot_check'
  | 'unreachable';

export type DomainLinkResult =
  | { readonly kind: 'confirmed'; readonly companyId: string }
  | { readonly kind: 'not_confirmed'; readonly reason: DomainLinkRefusal }
  /** Two companies passed: nobody is confirmed and staff decide. */
  | { readonly kind: 'staff_decides'; readonly companyIds: readonly string[] };

export interface DomainLinkDeps {
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
}

/** Lower case letters and digits only, so punctuation and spaces do not matter. */
/** One normal form for a board's address: hiring systems treat these slugs without case. */
const boardKey = (ats: string, slug: string): string => `${ats}/${slug.toLowerCase()}`;

const squashName = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

type Page =
  | { readonly kind: 'ok'; readonly html: string; readonly url: string }
  | { readonly kind: 'refused'; readonly reason: DomainLinkRefusal };

async function readPage(deps: DomainLinkDeps, address: string, domain: string): Promise<Page> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { kind: 'refused', reason: 'unreachable' };
  }
  if (url.protocol !== 'https:' || registrableDomain(url.hostname) !== domain)
    return { kind: 'refused', reason: 'foreign_domain' };
  try {
    if (!(await deps.robots.isAllowed(url))) return { kind: 'refused', reason: 'robots' };
    const res = await deps.fetcher({ url: url.href, accept: 'text/html' });
    // Every hop, and the end, must stay on the company's own domain.
    for (const hop of [...res.redirects, res.url]) {
      let host: string;
      try {
        host = new URL(hop).hostname;
      } catch {
        return { kind: 'refused', reason: 'foreign_domain' };
      }
      if (registrableDomain(host) !== domain) return { kind: 'refused', reason: 'foreign_domain' };
    }
    if (crawlChallengeOf(res) !== null) return { kind: 'refused', reason: 'bot_check' };
    if (res.status < 200 || res.status >= 300) return { kind: 'refused', reason: 'unreachable' };
    if (!(res.headers['content-type'] ?? '').toLowerCase().includes('html'))
      return { kind: 'refused', reason: 'unreachable' };
    return { kind: 'ok', html: res.body.toString('utf8'), url: res.url };
  } catch {
    return { kind: 'refused', reason: 'unreachable' };
  }
}

function boardsOn(html: string, pageUrl: string): Set<string> {
  const found = new Set<string>();
  for (const href of linkTargets(html)) {
    let abs: string;
    try {
      abs = new URL(href, pageUrl).href;
    } catch {
      continue;
    }
    const b = boardFromUrl(abs);
    if (b !== undefined) found.add(boardKey(b.ats, b.slug));
  }
  return found;
}

/** The first link on the page to a careers-looking address on the company's own domain. */
function careersLink(html: string, pageUrl: string, domain: string): string | undefined {
  for (const href of linkTargets(html)) {
    try {
      const u = new URL(href, pageUrl);
      if (u.protocol === 'https:' && registrableDomain(u.hostname) === domain) {
        if (CAREERS_PATH.test(u.pathname.toLowerCase()) && u.pathname !== '/') {
          u.hash = '';
          return u.href;
        }
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

async function walk(
  deps: DomainLinkDeps,
  domainName: string,
  target: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: DomainLinkRefusal }> {
  const domain = registrableDomain(domainName);
  if (domain === null) return { ok: false, reason: 'no_company' };
  const front = await readPage(deps, `https://${domainName}/`, domain);
  if (front.kind === 'refused') return { ok: false, reason: front.reason };
  const boards = boardsOn(front.html, front.url);
  const careers = careersLink(front.html, front.url, domain);
  if (careers !== undefined) {
    const page = await readPage(deps, careers, domain);
    // A refusal on the second page is not fatal: the front page alone may carry the link.
    if (page.kind === 'ok') for (const b of boardsOn(page.html, page.url)) boards.add(b);
  }
  if (boards.size > DOMAIN_LINK_MAX_BOARDS) return { ok: false, reason: 'too_many_boards' };
  return boards.has(target) ? { ok: true } : { ok: false, reason: 'no_link' };
}

/**
 * Decides whether a board counts as a registry company's own. See the file comment for the rule.
 * The stated name and the slug are page text and a user's choice of slug: they only select which
 * registry companies are tried, and the link on the company's own domain decides.
 */
export async function checkDomainLink(
  deps: DomainLinkDeps,
  input: DomainLinkInput,
): Promise<DomainLinkResult> {
  const names = new Set(
    [input.statedName ?? '', input.board.slug].map(squashName).filter((n) => n !== ''),
  );
  const tried = input.companies
    .filter((c) => c.domain !== '' && names.has(squashName(c.normalizedName)))
    .slice(0, DOMAIN_LINK_MAX_COMPANIES);
  if (tried.length === 0) return { kind: 'not_confirmed', reason: 'no_company' };
  const target = boardKey(input.board.ats, input.board.slug);
  const passed: string[] = [];
  let reason: DomainLinkRefusal = 'no_link';
  for (const company of tried) {
    const r = await walk(deps, company.domain, target);
    if (r.ok) passed.push(company.id);
    else reason = r.reason;
  }
  if (passed.length > 1) return { kind: 'staff_decides', companyIds: passed };
  const only = passed[0];
  return only === undefined
    ? { kind: 'not_confirmed', reason }
    : { kind: 'confirmed', companyId: only };
}
