/**
 * CSP violation reports (T-804, F-29). A browser posts what its page blocked; the body is attacker
 * controlled, so only three closed fields leave this module: the violated directive (from a list),
 * the blocked source as an origin or a keyword (never a path or query), and the page's path with
 * the query dropped and ids replaced. Nothing else of the report is kept, logged or counted.
 */
import { CSP_DIRECTIVES, type CspDirective } from '@autopilot/contracts';
import { defineCounter } from '@autopilot/observability';

export interface CspViolation {
  readonly directive: CspDirective;
  /** An origin (`https://cdn.example`), a keyword (`inline`, `eval`, `data`, `blob`) or `other`. */
  readonly blocked: string;
  /** The document's path: no query, no fragment, ids as `:id`. */
  readonly path: string;
}

export const cspViolations = defineCounter({
  name: 'web.csp.violations',
  description: 'Content-Security-Policy violations the browsers reported, by violated directive',
  unit: '1',
  attributes: ['csp_directive'],
  rollups: [[]],
});

/** A report may hold a few violations (Reporting API batches); more than this are ignored. */
export const MAX_VIOLATIONS_PER_REPORT = 10;

const MAX_PATH_CHARS = 120;
const MAX_ORIGIN_CHARS = 200;
const KEYWORDS = new Set(['inline', 'eval', 'data', 'blob', 'about', 'self', 'wasm-eval']);
const DIRECTIVES: ReadonlySet<string> = new Set(CSP_DIRECTIVES);
/** A route word: lower-case letters and hyphens only. Anything else (digits, long or mixed tokens) is an id. */
const WORD_SEGMENT = /^[a-z][a-z-]{0,31}$/u;
const EXTENSION_SCHEMES = new Set([
  'chrome-extension:',
  'moz-extension:',
  'safari-web-extension:',
  'safari-extension:',
  'ms-browser-extension:',
]);

const asString = (v: unknown): string => (typeof v === 'string' ? v : '');
const asObject = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export function directiveOf(raw: string): CspDirective {
  // `script-src-elem 'self' ...` (older browsers send the whole policy) names the directive first.
  const name = raw.trim().split(/\s+/u)[0]?.toLowerCase() ?? '';
  return DIRECTIVES.has(name) ? (name as CspDirective) : 'other';
}

export function blockedOf(raw: string): string {
  const v = raw.trim();
  if (KEYWORDS.has(v.toLowerCase())) return v.toLowerCase();
  if (v === '') return 'inline';
  try {
    const u = new URL(v);
    if (EXTENSION_SCHEMES.has(u.protocol)) return 'browser-extension';
    if (u.protocol === 'http:' || u.protocol === 'https:')
      return u.origin.slice(0, MAX_ORIGIN_CHARS);
    if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:')
      return u.protocol.slice(0, -1);
  } catch {
    // Not a URL: fall through.
  }
  return 'other';
}

export function pathOf(raw: string): string {
  try {
    const u = new URL(raw);
    const segments = u.pathname
      .split('/')
      .filter((s) => s !== '')
      .slice(0, 6)
      .map((s) => (WORD_SEGMENT.test(s) ? s : ':id'));
    return `/${segments.join('/')}`.slice(0, MAX_PATH_CHARS);
  } catch {
    return '/';
  }
}

function violation(directive: string, blocked: string, doc: string): CspViolation {
  return { directive: directiveOf(directive), blocked: blockedOf(blocked), path: pathOf(doc) };
}

/** Reads the three browser shapes (report-uri, Reporting API, plain JSON); anything else yields none. */
export function violationsFrom(raw: Buffer | undefined): CspViolation[] {
  if (raw === undefined || raw.length === 0) return [];
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch {
    return [];
  }
  const out: CspViolation[] = [];
  const legacy = asObject(asObject(json)?.['csp-report']);
  if (legacy) {
    out.push(
      violation(
        asString(legacy['effective-directive']) || asString(legacy['violated-directive']),
        asString(legacy['blocked-uri']),
        asString(legacy['document-uri']),
      ),
    );
  } else if (Array.isArray(json)) {
    for (const entry of json.slice(0, MAX_VIOLATIONS_PER_REPORT)) {
      const e = asObject(entry);
      const body = asObject(e?.body);
      if (e?.type !== 'csp-violation' || !body) continue;
      out.push(
        violation(
          asString(body.effectiveDirective) || asString(body.violatedDirective),
          asString(body.blockedURL) || asString(body['blocked-uri']),
          asString(body.documentURL) || asString(body['document-uri']),
        ),
      );
    }
  }
  return out.slice(0, MAX_VIOLATIONS_PER_REPORT);
}
