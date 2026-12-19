/** Salary normalization (T-306 section 3.4). Pure; no FX, no inference from the title. */

export type CompPeriod = 'year' | 'month' | 'hour';
export type CompSource = 'ats' | 'text';

export interface NormalizedComp {
  /** Always annual. */
  readonly min: number;
  readonly max: number;
  readonly currency: string;
  readonly period: CompPeriod;
  readonly source: CompSource;
}

const HOURS_PER_YEAR = 2_080;
export const COMP_FLOOR = 10_000;
export const COMP_CEILING = 2_000_000;
const MAX_SPREAD = 4;

const SYMBOLS: Readonly<Record<string, string>> = { $: 'USD', '£': 'GBP', '€': 'EUR', '₹': 'INR' };
const ISO = /\b(USD|CAD|GBP|EUR|AUD|INR|CHF|SEK|NZD|SGD)\b/;

function annualize(value: number, period: CompPeriod): number {
  if (period === 'hour') return Math.round(value * HOURS_PER_YEAR);
  if (period === 'month') return Math.round(value * 12);
  return Math.round(value);
}

/** Drops a range that cannot be a real annual salary rather than storing a wrong number. */
function sane(min: number, max: number): boolean {
  return (
    Number.isFinite(min) &&
    Number.isFinite(max) &&
    min >= COMP_FLOOR &&
    max <= COMP_CEILING &&
    min <= max &&
    max / min <= MAX_SPREAD
  );
}

export interface StructuredComp {
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly currency?: string | undefined;
}

const NUM = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?([kKmM])?`;
const CUR = String.raw`(?:(USD|CAD|GBP|EUR|AUD|INR)\s?)?([$£€₹])?\s?`;
const PERIOD_MARK = String.raw`(?:\s?(?:\/|per\s)\s?(?:hr|hour|yr|year|mo|month)\b)?`;
const RANGE = new RegExp(
  `${CUR}${NUM}${PERIOD_MARK}\\s?(?:-|–|—|to|and)\\s?${CUR}${NUM}(?:\\s?(USD|CAD|GBP|EUR|AUD|INR))?`,
  'g',
);
const SINGLE = new RegExp(`${CUR}${NUM}`, 'g');

const SECTION =
  /(pay range|compensation|salary|base pay|pay band|annual (salary|base)|hourly (rate|pay|wage)|wage range|base salary)/i;
const TRAPS =
  /(401\s?\(?k\)?|bonus|equity|stock|rsu|relocation|sign-?on|signing|commission|ote\b|referral|stipend|\bpto\b|per diem|match(ing)?\b)/i;

function toNumber(raw: string, suffix: string | undefined): number {
  const n = Number(raw.replace(/,/g, ''));
  if (suffix === undefined || suffix === '') return n;
  return suffix.toLowerCase() === 'k' ? n * 1_000 : n * 1_000_000;
}

function periodNear(window: string, value: number): CompPeriod {
  if (/(\/\s?(hr|hour)\b|per hour|an hour|hourly|\/h\b)/i.test(window)) return 'hour';
  if (/(\/\s?(mo|month)\b|per month|monthly|a month)/i.test(window)) return 'month';
  if (/(\/\s?(yr|year)\b|per year|annual|a year|yearly|per annum|p\.a\.)/i.test(window))
    return 'year';
  // No period words: small figures are hourly rates, everything else is annual.
  return value < 500 ? 'hour' : 'year';
}

interface Candidate {
  readonly min: number;
  readonly max: number;
  readonly currency: string;
  readonly period: CompPeriod;
  readonly inSection: boolean;
}

function currencyOf(
  iso1: string | undefined,
  sym1: string | undefined,
  iso2: string | undefined,
  sym2: string | undefined,
  trailing: string | undefined,
  window: string,
): string {
  const named = iso1 ?? iso2 ?? trailing;
  if (named !== undefined) return named;
  const sym = sym1 ?? sym2;
  if (sym !== undefined) return SYMBOLS[sym] ?? 'USD';
  return ISO.exec(window)?.[1] ?? 'USD';
}

function candidatesIn(text: string): Candidate[] {
  const out: Candidate[] = [];
  RANGE.lastIndex = 0;
  for (let m = RANGE.exec(text); m !== null; m = RANGE.exec(text)) {
    const [, iso1, sym1, n1, k1, iso2, sym2, n2, k2, trailing] = m;
    if (n1 === undefined || n2 === undefined) continue;
    const before = text.slice(Math.max(0, m.index - 90), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
    const hasMoneyMark =
      [sym1, sym2, iso1, iso2, trailing].some((x) => x !== undefined) || SECTION.test(before);
    if (!hasMoneyMark) continue;
    const joined = /^\s*(plus|and|\+|with|,)\b|^\s*[+,]/i.test(after);
    if (TRAPS.test(before.slice(-40)) || (!joined && TRAPS.test(after.slice(0, 20)))) continue;
    // "5-7 years" is experience, not pay.
    if (
      /^\s*\+?\s*(years?|yrs?|months?\b(?! pay)|days|hours? per week|weeks?)/i.test(after) &&
      !/[$£€₹]/.test(m[0])
    )
      continue;
    let lo = toNumber(n1, k1);
    const hi = toNumber(n2, k2);
    // "$120-150k": the left figure inherits the right figure's k suffix.
    if (k1 === undefined && k2 !== undefined && lo < 1_000 && hi >= 1_000) lo *= 1_000;
    const window = `${before.slice(-30)} ${m[0]} ${after}`;
    const period = periodNear(`${m[0]} ${after}`, lo);
    out.push({
      min: lo,
      max: hi,
      currency: currencyOf(iso1, sym1, iso2, sym2, trailing, window),
      period,
      inSection: SECTION.test(before),
    });
  }
  return out;
}

/** Parses pay out of a description. Returns null when nothing safe is found. */
export function parseCompFromText(text: string): NormalizedComp | null {
  const found = candidatesIn(text)
    .map((c) => ({ ...c, aMin: annualize(c.min, c.period), aMax: annualize(c.max, c.period) }))
    .filter((c) => sane(c.aMin, c.aMax));
  if (found.length === 0) return null;
  const preferred = found.some((c) => c.inSection) ? found.filter((c) => c.inSection) : found;
  // The widest range wins (pay-transparency tables list one range per state).
  const cur = preferred[0]?.currency ?? 'USD';
  const same = preferred.filter((c) => c.currency === cur);
  const min = Math.min(...same.map((c) => c.aMin));
  const max = Math.max(...same.map((c) => c.aMax));
  const period = same[0]?.period ?? 'year';
  if (!sane(min, max)) {
    // Mixed tables can exceed the spread; fall back to the first range alone.
    const first = same[0];
    if (first === undefined) return null;
    return {
      min: first.aMin,
      max: first.aMax,
      currency: cur,
      period: first.period,
      source: 'text',
    };
  }
  return { min, max, currency: cur, period, source: 'text' };
}

/** Structured comp from the connector wins; otherwise the description is parsed. */
export function normalizeComp(
  structured: StructuredComp | undefined,
  description: string | null | undefined,
): NormalizedComp | null {
  const min = structured?.min;
  const max = structured?.max ?? structured?.min;
  if (min !== undefined && max !== undefined && sane(min, max)) {
    return { min, max, currency: structured?.currency ?? 'USD', period: 'year', source: 'ats' };
  }
  if (description === null || description === undefined || description === '') return null;
  return parseCompFromText(description);
}
