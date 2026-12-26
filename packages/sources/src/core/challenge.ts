/**
 * Bot-check detection for the crawl (T-950 §D5, CLAUDE.md, ADR-0034). A deterministic, pure test
 * of a fetch result: `crawlChallengeOf` says whether a response is a vendor's bot check or block
 * page. It reads only the status, the headers and the first 16 KB of the body, and it never
 * interacts with a check: no token, no script, no retry with other headers or another address.
 * A hit pauses the board until a review (packages/db/src/discovery.ts, `paused`).
 *
 * The vendors are the ones the apply-side classifier knows (packages/ats-core challenges.ts,
 * T-954), plus the three block pages that front most career sites. A block status (403, 429, 503)
 * counts only together with a known marker, so an ordinary error page is not a challenge. A 200
 * counts only when the whole page is an interstitial: short, HTML, and carrying a marker.
 */
import type { FetchResult } from './fetcher.js';

export type ChallengeVendor =
  'cloudflare' | 'akamai' | 'perimeterx' | 'datadome' | 'imperva' | 'captcha';

export interface CrawlChallenge {
  readonly vendor: ChallengeVendor;
  /** The marker that decided, for traces: a fixed name, never page text. */
  readonly evidence: string;
}

/** The part of a response the detector reads (a `FetchResult` satisfies it). */
export type ChallengeInput = Pick<FetchResult, 'status' | 'headers' | 'body'>;

/** The detector reads this much of the body and no more. */
export const CHALLENGE_BODY_BYTES = 16 * 1024;
const BLOCK_STATUSES: ReadonlySet<number> = new Set([403, 429, 503]);

interface BodyRule {
  readonly vendor: ChallengeVendor;
  readonly evidence: string;
  readonly marker: RegExp;
}

// First match wins. Every marker is a fixed string a vendor puts on its own page.
const BODY_RULES: readonly BodyRule[] = [
  {
    vendor: 'cloudflare',
    evidence: 'cdn-cgi-challenge',
    marker: /\/cdn-cgi\/challenge-platform\//,
  },
  {
    vendor: 'cloudflare',
    evidence: 'just-a-moment',
    marker: /<title>just a moment\.\.\.<\/title>/,
  },
  {
    vendor: 'cloudflare',
    evidence: 'attention-required',
    marker: /<title>attention required! \| cloudflare<\/title>/,
  },
  { vendor: 'cloudflare', evidence: 'browser-verification', marker: /cf-browser-verification/ },
  { vendor: 'perimeterx', evidence: 'px-captcha', marker: /px-captcha|_pxappid|perimeterx/ },
  { vendor: 'datadome', evidence: 'datadome', marker: /geo\.captcha-delivery\.com|datadome/ },
  { vendor: 'imperva', evidence: 'incapsula', marker: /_incapsula_resource|incapsula incident id/ },
  { vendor: 'akamai', evidence: 'edgesuite', marker: /errors\.edgesuite\.net|akamai reference #/ },
];

/** A visible check widget on a block page. Not a marker for a 200, which may embed a form. */
const WIDGET = /g-recaptcha|h-captcha|cf-turnstile|arkoselabs|funcaptcha|geetest/;

function headerRule(headers: Readonly<Record<string, string>>): CrawlChallenge | null {
  const get = (name: string): string => (headers[name] ?? '').toLowerCase();
  if (get('cf-mitigated') === 'challenge')
    return { vendor: 'cloudflare', evidence: 'cf-mitigated' };
  if (headers['x-datadome'] !== undefined || get('server') === 'datadome') {
    return { vendor: 'datadome', evidence: 'x-datadome' };
  }
  if (Object.keys(headers).some((h) => h.startsWith('x-px-'))) {
    return { vendor: 'perimeterx', evidence: 'x-px' };
  }
  if (headers['x-iinfo'] !== undefined && headers['x-cdn'] === 'Imperva') {
    return { vendor: 'imperva', evidence: 'x-iinfo' };
  }
  return null;
}

/**
 * Whether the response is a bot check or a block page, and whose. Null for an ordinary answer,
 * including an ordinary 403, 429 or 503 (those are handled as failures and by the host budget).
 */
export function crawlChallengeOf(res: ChallengeInput): CrawlChallenge | null {
  const byHeader = headerRule(res.headers);
  if (byHeader !== null) return byHeader;
  const blocked = BLOCK_STATUSES.has(res.status);
  const ok = res.status >= 200 && res.status < 300;
  if (!blocked && !ok) return null;
  const html = (res.headers['content-type'] ?? '').toLowerCase().includes('html');
  // A 200 is a challenge only when the entire page is the interstitial.
  if (ok && (!html || res.body.length > CHALLENGE_BODY_BYTES)) return null;
  const text = res.body.subarray(0, CHALLENGE_BODY_BYTES).toString('latin1').toLowerCase();
  for (const rule of BODY_RULES) {
    if (rule.marker.test(text)) return { vendor: rule.vendor, evidence: rule.evidence };
  }
  if (blocked && WIDGET.test(text)) return { vendor: 'captcha', evidence: 'widget' };
  return null;
}

/** Thrown by the discovery client for a response `crawlChallengeOf` matched. */
export class CrawlChallengeError extends Error {
  readonly code = 'bot_check';
  constructor(readonly vendor: ChallengeVendor) {
    super(`bot check from ${vendor}`);
    this.name = 'CrawlChallengeError';
  }
}
