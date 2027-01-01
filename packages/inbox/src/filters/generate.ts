import {
  ATS_SENDER_DOMAINS,
  PROTECTED_TERMS,
  REJECTION_EXCLUDES,
  REJECTION_PHRASES,
} from './lexicons.js';

export const LABEL_ALL = 'Autopilot';
export const LABEL_CLOSED = 'Autopilot/Closed';

export interface FilterConfig {
  /** The user's plus address, e.g. you+jobs@gmail.com (ADR-0005). */
  plusAddress: string;
  atsDomains?: readonly string[];
  rejectionPhrases?: readonly string[];
}

export class FilterConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FilterConfigError';
  }
}

const EMAIL = /^[a-z0-9._%-]+\+[a-z0-9-]{1,32}@[a-z0-9.-]+\.[a-z]{2,}$/;
const DOMAIN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/;
// Letters, digits, spaces and light punctuation only: nothing that could break out of a quoted Gmail phrase.
const PHRASE = /^[a-z0-9][a-z0-9 ',.-]{2,78}[a-z0-9.]$/;

function containsProtectedTerm(phrase: string): string | undefined {
  const words = ` ${phrase.toLowerCase().replace(/[^a-z0-9-]+/g, ' ')} `;
  return PROTECTED_TERMS.find((t) => words.includes(` ${t} `) || words.includes(` ${t}s `));
}

export interface ResolvedConfig {
  plusAddress: string;
  atsDomains: string[];
  rejectionPhrases: string[];
}

/** Validates and normalizes input; throws FilterConfigError. The skip-inbox filter never carries a protected term (T-501 AC 2). */
export function validateFilterConfig(config: FilterConfig): ResolvedConfig {
  const plusAddress = config.plusAddress.trim().toLowerCase();
  if (!EMAIL.test(plusAddress))
    throw new FilterConfigError('plusAddress must be a plus-address such as you+jobs@gmail.com');
  const atsDomains = [...(config.atsDomains ?? ATS_SENDER_DOMAINS)].map((d) =>
    d.trim().toLowerCase(),
  );
  if (atsDomains.length === 0) throw new FilterConfigError('at least one ATS domain is required');
  for (const d of atsDomains)
    if (!DOMAIN.test(d)) throw new FilterConfigError(`invalid domain: ${d}`);
  const rejectionPhrases = [...(config.rejectionPhrases ?? REJECTION_PHRASES)].map((p) =>
    p.trim().toLowerCase(),
  );
  if (rejectionPhrases.length === 0)
    throw new FilterConfigError('at least one rejection phrase is required');
  for (const p of rejectionPhrases) {
    if (!PHRASE.test(p)) throw new FilterConfigError(`invalid rejection phrase: ${p}`);
    if (/\bor\b|\band\b/.test(p))
      throw new FilterConfigError(`rejection phrase contains an operator word: ${p}`);
    const hit = containsProtectedTerm(p);
    if (hit)
      throw new FilterConfigError(`rejection phrase "${p}" contains protected term "${hit}"`);
  }
  return {
    plusAddress,
    atsDomains: [...new Set(atsDomains)],
    rejectionPhrases: [...new Set(rejectionPhrases)],
  };
}

const xmlEscape = (s: string): string =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

interface Filter {
  query: string;
  properties: [string, string][];
}

function entry(f: Filter): string {
  const props = f.properties
    .map(([k, v]) => `    <apps:property name='${xmlEscape(k)}' value='${xmlEscape(v)}'/>`)
    .join('\n');
  return `  <entry>\n    <category term='filter'></category>\n    <title>Mail Filter</title>\n    <content></content>\n    <apps:property name='hasTheWord' value='${xmlEscape(f.query)}'/>\n${props}\n  </entry>`;
}

/** The filters, in import order. Exposed so tests can inspect queries without parsing XML. */
export function buildFilters(config: FilterConfig): Filter[] {
  const c = validateFilterConfig(config);
  const to = `to:(${c.plusAddress})`;
  const from = `from:(${c.atsDomains.join(' OR ')})`;
  const phrases = c.rejectionPhrases.map((p) => `"${p}"`).join(' OR ');
  const excludes = REJECTION_EXCLUDES.map((p) => (p.includes(' ') ? `"${p}"` : p)).join(' OR ');
  return [
    // 1. All mail to the plus address: label it, keep it in the inbox, never spam.
    {
      query: to,
      properties: [
        ['label', LABEL_ALL],
        ['shouldNeverSpam', 'true'],
      ],
    },
    // 2. Mail from known ATS domains: same label (covers forms that stripped the +tag).
    {
      query: from,
      properties: [
        ['label', LABEL_ALL],
        ['shouldNeverSpam', 'true'],
      ],
    },
    // 3. Rejections only: label Closed and skip the inbox. Matches rejection phrases and nothing else.
    {
      query: `${to} (${phrases}) -(${excludes})`,
      properties: [
        ['label', LABEL_CLOSED],
        ['shouldSkipInbox', 'true'],
      ],
    },
  ];
}

/** Gmail "Import filters" feed (mailFilters.xml). Pure and deterministic. */
export function generateMailFiltersXml(config: FilterConfig): string {
  const entries = buildFilters(config).map(entry).join('\n');
  return `<?xml version='1.0' encoding='UTF-8'?>\n<feed xmlns='http://www.w3.org/2005/Atom' xmlns:apps='http://schemas.google.com/apps/2006'>\n  <title>Mail Filters</title>\n${entries}\n</feed>\n`;
}
