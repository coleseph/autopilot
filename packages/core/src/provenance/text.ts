import { normalizeLoose } from '../experience/normalize.js';

/** Small text helpers shared by the provenance checks. */

/** Linear-time edge trims (an anchored `[...]+$` regex backtracks on long runs). */
export function trimEnd(s: string, drop: (c: string) => boolean): string {
  let end = s.length;
  while (end > 0 && drop(s.charAt(end - 1))) end--;
  return s.slice(0, end);
}
export function trimStart(s: string, drop: (c: string) => boolean): string {
  let start = 0;
  while (start < s.length && drop(s.charAt(start))) start++;
  return s.slice(start);
}

/** Lowercased words of `s` in order, hyphenated words kept whole. */
export function wordsOf(s: string): string[] {
  return normalizeLoose(s)
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((w) => w !== '');
}

/** The words of `s`, plus two-word sequences. */
export function wordTokens(s: string): Set<string> {
  const words = wordsOf(s);
  const out = new Set(words);
  for (let i = 0; i + 1 < words.length; i++) out.add(`${words[i] ?? ''} ${words[i + 1] ?? ''}`);
  return out;
}
