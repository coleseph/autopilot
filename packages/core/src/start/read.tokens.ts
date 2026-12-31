/**
 * Tokens of one message and the shared helpers of the readers (T-866 D3). Every reader marks the
 * tokens it used, so that no token gives two facts.
 */
import { NEGATORS } from './lexicon.data.js';

export interface Token {
  readonly index: number;
  /** As typed. */
  readonly raw: string;
  /** Lower case, apostrophes straightened. Typo repair may change it. */
  w: string;
  readonly start: number;
  readonly end: number;
  /** A comma, full stop or other mark that ends a clause. */
  readonly sep: boolean;
  used: boolean;
  /** Inside a "not" scope. */
  neg: boolean;
}

const TOKEN = /[\p{L}\p{N}][\p{L}\p{N}'’]*|[,;.!?:()\u2014\u2013]|\s-\s/gu;
const NEG_SCOPE_WORDS = 5;

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const raw = m[0];
    const sep = !/^[\p{L}\p{N}]/u.test(raw);
    out.push({
      index: out.length,
      raw,
      w: raw.toLowerCase().replace(/’/gu, "'"),
      start: m.index,
      end: m.index + raw.length,
      sep,
      used: sep,
      neg: false,
    });
  }
  return out;
}

/** A "not" reaches to the next mark, to "but", or 5 words. `instead of` and `rather than` too. */
export function markNegation(tokens: Token[]): void {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === undefined || t.sep) continue;
    const prev = tokens[i - 1]?.w;
    const instead = (t.w === 'of' && prev === 'instead') || (t.w === 'than' && prev === 'rather');
    if (!NEGATORS.has(t.w) && !instead) continue;
    let words = 0;
    for (let j = i + 1; j < tokens.length && words < NEG_SCOPE_WORDS; j++) {
      const n = tokens[j];
      if (n === undefined || n.sep || n.w === 'but') break;
      n.neg = true;
      words++;
    }
  }
}

/** Marks the tokens that overlap a character range and returns their positions. */
export function markRange(tokens: readonly Token[], start: number, end: number): number[] {
  const hit: number[] = [];
  for (const t of tokens) {
    if (t.sep || t.end <= start || t.start >= end) continue;
    t.used = true;
    hit.push(t.index);
  }
  return hit;
}

/** The unused words in a row from `i`, at most `n`, without a mark or a used word between. */
export function windowAt(tokens: readonly Token[], i: number, n: number): readonly Token[] | null {
  const out = tokens.slice(i, i + n);
  if (out.length < n || out.some((t) => t.sep || t.used)) return null;
  return out;
}

/** A pad of spaces the same length, so character offsets stay true. */
export const blank = (text: string, start: number, end: number): string =>
  text.slice(0, start) + ' '.repeat(end - start) + text.slice(end);

export const words = (ts: readonly Token[]): string => ts.map((t) => t.w).join(' ');
