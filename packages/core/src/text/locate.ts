/**
 * Locates a model-quoted span in the source text (T-306 section 5.3, shared with T-203).
 * Exact match first, then a whitespace- and case-insensitive match. Returns the span in the
 * ORIGINAL text, or null when the quote is not there: a quote the model invented is dropped.
 */
export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

function foldWithMap(text: string): { folded: string; map: number[] } {
  const chars: string[] = [];
  const map: number[] = [];
  let lastSpace = true;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? '';
    if (/\s/.test(ch)) {
      if (!lastSpace) {
        chars.push(' ');
        map.push(i);
        lastSpace = true;
      }
      continue;
    }
    chars.push(ch.toLowerCase());
    map.push(i);
    lastSpace = false;
  }
  return { folded: chars.join(''), map };
}

export function locate(text: string, quote: string): TextSpan | null {
  if (quote.trim().length === 0) return null;
  const exact = text.indexOf(quote);
  if (exact >= 0) return { start: exact, end: exact + quote.length };
  const { folded, map } = foldWithMap(text);
  const needle = foldWithMap(quote.trim()).folded.trimEnd();
  if (needle === '') return null;
  const at = folded.indexOf(needle);
  if (at < 0) return null;
  const start = map[at];
  const last = map[at + needle.length - 1];
  if (start === undefined || last === undefined) return null;
  return { start, end: last + 1 };
}
