/**
 * Job URL resolver (T-301, D-11, ADR-0011). Pure: never fetches anything.
 *
 * Maps a job URL to a canonical ATS posting when the URL itself says which
 * board and posting it is. Saved LinkedIn, Indeed and Glassdoor URLs are never
 * fetched: we keep only their job id and the title/company the user's extension
 * captured, and look the posting up among the ATS jobs we already know (or a
 * nested ATS link in the URL's own query string, which some apply buttons carry).
 */
import type { AggregatorSite, AtsKind } from '@autopilot/contracts';

export type Resolution =
  | {
      readonly kind: 'ats_posting';
      readonly ats: AtsKind;
      readonly boardSlug: string;
      readonly externalId: string;
      readonly canonicalUrl: string;
      readonly boardUrl: string;
    }
  | {
      /** Company career site embedding an ATS posting (gh_jid / ashby_jid): board unknown from the URL. */
      readonly kind: 'ats_hint';
      readonly ats: AtsKind;
      readonly externalId: string;
      readonly host: string;
    }
  | {
      readonly kind: 'aggregator';
      readonly site: AggregatorSite;
      readonly fetch: false;
      readonly externalRef?: string;
      readonly hint: { readonly title?: string; readonly company?: string };
      readonly embedded?: Extract<Resolution, { kind: 'ats_posting' }>;
    }
  | { readonly kind: 'unknown'; readonly url: string }
  | { readonly kind: 'invalid'; readonly reason: 'not_a_url' | 'not_https' };

type AtsPosting = Extract<Resolution, { kind: 'ats_posting' }>;

const MAX_URL = 4096;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS = /^\d{1,20}$/;

const GREENHOUSE_HOSTS = new Set([
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'job-boards.eu.greenhouse.io',
  'boards.eu.greenhouse.io',
  'boards-api.greenhouse.io',
]);
const LEVER_HOSTS = new Set(['jobs.lever.co', 'jobs.eu.lever.co']);
const ASHBY_HOSTS = new Set(['jobs.ashbyhq.com']);

/** True when `host` serves one of the ATS families we apply through (TM-DSC-02). */
export function isKnownAtsHost(host: string): boolean {
  const h = host.toLowerCase();
  return GREENHOUSE_HOSTS.has(h) || LEVER_HOSTS.has(h) || ASHBY_HOSTS.has(h);
}

function greenhouse(slug: string, id: string): AtsPosting | undefined {
  if (!SLUG.test(slug) || !DIGITS.test(id)) return undefined;
  const s = slug.toLowerCase();
  return {
    kind: 'ats_posting',
    ats: 'greenhouse',
    boardSlug: s,
    externalId: id,
    canonicalUrl: `https://job-boards.greenhouse.io/${s}/jobs/${id}`,
    boardUrl: `https://job-boards.greenhouse.io/${s}`,
  };
}

function uuidPosting(
  ats: 'lever' | 'ashby',
  base: string,
  slug: string,
  id: string,
): AtsPosting | undefined {
  if (!SLUG.test(slug) || !UUID.test(id)) return undefined;
  const s = ats === 'lever' ? slug.toLowerCase() : slug;
  const i = id.toLowerCase();
  return {
    kind: 'ats_posting',
    ats,
    boardSlug: s,
    externalId: i,
    canonicalUrl: `${base}/${s}/${i}`,
    boardUrl: `${base}/${s}`,
  };
}

function resolveAts(url: URL): AtsPosting | undefined {
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter((p) => p !== '');
  if (GREENHOUSE_HOSTS.has(host)) {
    const forSlug = url.searchParams.get('for');
    const token = url.searchParams.get('token');
    if (forSlug !== null && token !== null) return greenhouse(forSlug, token);
    // boards-api: /v1/boards/{slug}/jobs/{id}
    if (parts[0] === 'v1' && parts[1] === 'boards' && parts[3] === 'jobs') {
      return greenhouse(parts[2] ?? '', parts[4] ?? '');
    }
    if (parts[1] === 'jobs') return greenhouse(parts[0] ?? '', parts[2] ?? '');
    return undefined;
  }
  if (LEVER_HOSTS.has(host)) {
    return uuidPosting('lever', 'https://jobs.lever.co', parts[0] ?? '', parts[1] ?? '');
  }
  if (ASHBY_HOSTS.has(host)) {
    return uuidPosting('ashby', 'https://jobs.ashbyhq.com', parts[0] ?? '', parts[1] ?? '');
  }
  return undefined;
}

/** LinkedIn, Indeed or Glassdoor, which are never fetched (ADR-0011). */
export function aggregatorSite(host: string): AggregatorSite | undefined {
  const labels = host.toLowerCase().split('.');
  if (labels.includes('linkedin')) return 'linkedin';
  if (labels.includes('indeed')) return 'indeed';
  if (labels.includes('glassdoor')) return 'glassdoor';
  return undefined;
}

/** Job id from /jobs/view/<slug-ending-in-digits>/ without a regex on user input. */
function linkedinViewId(pathname: string): string | null {
  const parts = pathname.split('/').filter((x) => x !== '');
  const i = parts.indexOf('view');
  if (i < 1 || parts[i - 1] !== 'jobs') return null;
  const seg = parts[i + 1] ?? '';
  let start = seg.length;
  while (start > 0 && seg.charCodeAt(start - 1) >= 48 && seg.charCodeAt(start - 1) <= 57)
    start -= 1;
  const id = seg.slice(start);
  return id.length > 0 && id.length <= 20 ? id : null;
}

function aggregatorRef(site: AggregatorSite, url: URL): string | undefined {
  const p = url.searchParams;
  let ref: string | null;
  if (site === 'linkedin') {
    ref = linkedinViewId(url.pathname) ?? p.get('currentJobId');
  } else if (site === 'indeed') {
    ref = p.get('jk') ?? p.get('vjk');
  } else {
    ref = p.get('jobListingId') ?? p.get('jl');
  }
  return ref !== null && /^[A-Za-z0-9_,.-]{1,64}$/.test(ref) ? ref : undefined;
}

function nestedAts(url: URL): AtsPosting | undefined {
  for (const key of ['url', 'redirect', 'dest', 'target', 'applyUrl']) {
    const v = url.searchParams.get(key);
    if (v === null) continue;
    try {
      const inner = new URL(v);
      if (inner.protocol === 'https:') {
        const hit = resolveAts(inner);
        if (hit) return hit;
      }
    } catch {
      // not a URL
    }
  }
  return undefined;
}

function cleanHint(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const v = value.replace(/\s+/g, ' ').trim().slice(0, 300);
  return v === '' ? undefined : v;
}

/**
 * Resolves a job URL. `hint` is what the user's extension captured when they saved
 * the page (title and company only, D-11); it is used for aggregator URLs.
 */
export function resolveJobUrl(
  input: string,
  hint: { readonly title?: string; readonly company?: string } = {},
): Resolution {
  if (input.length > MAX_URL) return { kind: 'invalid', reason: 'not_a_url' };
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return { kind: 'invalid', reason: 'not_a_url' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { kind: 'invalid', reason: 'not_a_url' };
  }
  const site = aggregatorSite(url.hostname);
  if (site) {
    const ref = aggregatorRef(site, url);
    const embedded = nestedAts(url);
    const title = cleanHint(hint.title);
    const company = cleanHint(hint.company);
    return {
      kind: 'aggregator',
      site,
      fetch: false,
      ...(ref === undefined ? {} : { externalRef: ref }),
      hint: {
        ...(title === undefined ? {} : { title }),
        ...(company === undefined ? {} : { company }),
      },
      ...(embedded === undefined ? {} : { embedded }),
    };
  }
  if (url.protocol !== 'https:') return { kind: 'invalid', reason: 'not_https' };
  const ats = resolveAts(url);
  if (ats) return ats;
  const gh = url.searchParams.get('gh_jid');
  if (gh !== null && DIGITS.test(gh)) {
    return {
      kind: 'ats_hint',
      ats: 'greenhouse',
      externalId: gh,
      host: url.hostname.toLowerCase(),
    };
  }
  const ashby = url.searchParams.get('ashby_jid');
  if (ashby !== null && UUID.test(ashby)) {
    return {
      kind: 'ats_hint',
      ats: 'ashby',
      externalId: ashby.toLowerCase(),
      host: url.hostname.toLowerCase(),
    };
  }
  url.hash = '';
  url.search = '';
  return { kind: 'unknown', url: url.href };
}
