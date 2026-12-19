/**
 * Locating model quotes in the resume text (docs/design/T-203.md section 7.1, AC 1). The model
 * returns quotes, never offsets; code finds them and owns every span. A quote that cannot be found
 * is not stored.
 */
import { normalizeLoose } from './normalize.js';

export type Span = readonly [number, number];

interface LooseView {
  text: string;
  /** `map[i]` is the index in the source of the view's character i. */
  map: number[];
}

const DASHES = /[‐‑‒–—―]/u;
const SINGLE_QUOTES = /[‘’ʼ`]/u;
const DOUBLE_QUOTES = /[“”]/u;

/** Builds the loose view (same rules as normalizeLoose) with an index map back to the source. */
export function looseView(source: string): LooseView {
  let text = '';
  const map: number[] = [];
  let pendingSpace = -1;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] ?? '';
    if (/\s/u.test(ch)) {
      if (text.length > 0 && pendingSpace < 0) pendingSpace = i;
      continue;
    }
    if (pendingSpace >= 0) {
      text += ' ';
      map.push(pendingSpace);
      pendingSpace = -1;
    }
    let c = ch.toLowerCase();
    if (DASHES.test(c)) c = '-';
    else if (SINGLE_QUOTES.test(c)) c = "'";
    else if (DOUBLE_QUOTES.test(c)) c = '"';
    for (const unit of c) {
      text += unit;
      map.push(i);
    }
  }
  return { text, map };
}

function cleanQuote(quote: string): string {
  return normalizeLoose(quote).replace(/^- /u, '');
}

/**
 * Finds `quote` in `text`, preferring the first match at or after `from` (document order, so
 * repeated bullets bind to distinct places), then any match. Exact first, then loose (case,
 * whitespace, quotes and dashes ignored). Returns null when the quote is not in the text.
 */
export function locateQuote(text: string, quote: string, from = 0, view?: LooseView): Span | null {
  const q = quote.trim();
  if (q.length < 3) return null;
  const exact = firstIndex(text, q, from);
  if (exact >= 0) return [exact, exact + q.length];

  const v = view ?? looseView(text);
  const lq = cleanQuote(q);
  if (lq.length < 3) return null;
  const startInView = v.map.findIndex((orig) => orig >= from);
  const at = firstIndex(v.text, lq, startInView < 0 ? v.text.length : startInView);
  if (at < 0) return null;
  const start = v.map[at] ?? 0;
  const end = (v.map[at + lq.length - 1] ?? start) + 1;
  return [start, end];
}

function firstIndex(haystack: string, needle: string, from: number): number {
  const after = haystack.indexOf(needle, from);
  return after >= 0 ? after : haystack.indexOf(needle);
}

/** True when the loose forms of the span's text and the quote are equal (the stored-span property). */
export function spanMatchesQuote(text: string, span: Span, quote: string): boolean {
  return cleanQuote(text.slice(span[0], span[1])) === cleanQuote(quote);
}
