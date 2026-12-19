/**
 * Faithfulness of a fact's text to its quote (docs/design/T-203.md section 7.2, abuse case AB-05).
 * The model may drop filler and fix grammar; it may not add a number, a tool or a claim.
 */
import { normalizeLoose } from './normalize.js';

const WORD_NUMBERS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  dozen: 12,
  double: 2,
  doubled: 2,
  triple: 3,
  tripled: 3,
  half: 0.5,
  halved: 0.5,
};
const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, mm: 1e6, b: 1e9, bn: 1e9 };
// The lookbehind pins matches to the start of a number, keeping the scan linear.
const NUMBER = /(?<![\d.,])(\d+(?:,\d{3})*(?:\.\d+)?|\.\d+) ?(k|mm|m|bn|b|x)?(?![\p{L}\d])/giu;

/** Every numeric value in `s`: digits (with k/m/b suffixes) and written-out numbers up to twenty. */
export function numbersIn(s: string): number[] {
  const out: number[] = [];
  for (const m of s.matchAll(NUMBER)) {
    const base = Number((m[1] ?? '').replace(/,/gu, ''));
    if (!Number.isFinite(base)) continue;
    const suffix = (m[2] ?? '').toLowerCase();
    out.push(suffix in SUFFIX ? base * (SUFFIX[suffix] ?? 1) : base);
  }
  for (const w of normalizeLoose(s).split(/[^a-z]+/u)) {
    const v = WORD_NUMBERS[w];
    if (v !== undefined) out.push(v);
  }
  return out;
}

const STOP = new Set(
  'a an the and or but of to in on for with by at from as into over per via is are was were be been being this that these those it its their our my i we me us team teams company across within while than more most new'.split(
    ' ',
  ),
);

/** Crude suffix stripper: enough to treat "reduced" and "reducing" as one word. */
function stem(w: string): string {
  for (const suffix of [
    'ations',
    'ation',
    'ments',
    'ment',
    'ings',
    'ing',
    'ies',
    'ied',
    'ed',
    'es',
    's',
    'ly',
  ]) {
    if (w.length - suffix.length >= 3 && w.endsWith(suffix)) return w.slice(0, -suffix.length);
  }
  return w;
}

/** Lowercased, stop words removed, stemmed content words. */
export function contentWords(s: string): string[] {
  return normalizeLoose(s)
    .split(/[^\p{L}\p{N}+#]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w) && !/^\d/u.test(w))
    .map(stem);
}

export interface FaithfulnessResult {
  /** Every number in the text (and the metric) appears in the quote with the same value. */
  readonly numbersOk: boolean;
  /** At most 3 content words, and at most 30%, are not in the quote. */
  readonly wordsOk: boolean;
}

export function checkFaithfulness(
  text: string,
  quote: string,
  metricValue: number | null,
): FaithfulnessResult {
  const quoteNumbers = numbersIn(quote);
  const has = (v: number) => quoteNumbers.some((q) => Math.abs(q - v) < 1e-9);
  const claimed = [...numbersIn(text), ...(metricValue === null ? [] : [metricValue])];
  const numbersOk = claimed.every(has);

  const quoteWords = new Set(contentWords(quote));
  const words = contentWords(text);
  const extra = words.filter((w) => !quoteWords.has(w)).length;
  const wordsOk = extra <= 3 && (words.length === 0 || extra / words.length <= 0.3);
  return { numbersOk, wordsOk };
}

/** True when `tool` appears in one of `quotes` as a whole word, ignoring case. */
export function toolInQuotes(tool: string, quotes: readonly string[]): boolean {
  const t = normalizeLoose(tool);
  if (t.length === 0) return false;
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u');
  return quotes.some((q) => re.test(normalizeLoose(q)));
}
