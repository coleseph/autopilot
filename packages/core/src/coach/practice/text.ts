/**
 * Transcript text helpers for practice scoring (T-602 design §5). Pure. A model quote counts only
 * if it is a substring of the transcript after the same normalisation on both sides, so a model
 * (or a transcript trying to steer one) cannot make up evidence.
 */

/** Lower case, NFKC, punctuation to spaces, one space between tokens. */
export function normalizeText(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .replace(/(^|\s)'+|'+(?=\s|$)/g, '$1')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Shortest quote that counts as evidence (normalised characters). */
export const MIN_QUOTE_CHARS = 8;

/** True when `quote` is long enough and appears in `transcript` on whole-token boundaries. */
export function quoteIsVerified(transcript: string, quote: string): boolean {
  const q = normalizeText(quote);
  if (q.length < MIN_QUOTE_CHARS) return false;
  const t = normalizeText(transcript);
  return ` ${t} `.includes(` ${q} `);
}

export function tokens(s: string): string[] {
  const n = normalizeText(s);
  return n === '' ? [] : n.split(' ');
}

export function wordCount(s: string): number {
  return tokens(s).length;
}
