/**
 * Transcript text helpers for practice scoring (T-602 design §5). Pure. A model quote counts only
 * if it is a substring of the transcript after the same normalisation on both sides, so a model
 * (or a transcript trying to steer one) cannot make up evidence.
 */

/** Lower case, NFKC, punctuation to spaces, one space between tokens. */
export function normalizeText(s: string): string {
  const spaced = s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ');
  // Strip apostrophes at token edges one token at a time (no backtracking regex on user text).
  const out: string[] = [];
  for (const raw of spaced.split(' ')) {
    let start = 0;
    let end = raw.length;
    while (start < end && raw[start] === "'") start += 1;
    while (end > start && raw[end - 1] === "'") end -= 1;
    if (end > start) out.push(raw.slice(start, end));
  }
  return out.join(' ');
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
