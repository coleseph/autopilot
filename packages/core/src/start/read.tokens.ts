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

const TOKEN = /[\p{L}\p{N}][\p{L}\p{N}'’]*|&|[,;.!?:()\u2014\u2013]|\s-\s/gu;
const NEG_SCOPE_WORDS = 5;

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const raw = m[0];
    const sep = raw !== '&' && !/^[\p{L}\p{N}]/u.test(raw);
    out.push({
      index: out.length,
      raw,
      w: raw === '&' ? 'and' : raw.toLowerCase().replace(/’/gu, "'"),
      start: m.index,
      end: m.index + raw.length,
      sep,
      used: sep,
      neg: false,
    });
  }
  return out;
}

/** Does the word at `i` open a "not" scope? */
function opensScope(tokens: readonly Token[], i: number): boolean {
  const t = tokens[i];
  if (t === undefined || t.sep) return false;
  const prev = tokens[i - 1]?.w;
  const instead = (t.w === 'of' && prev === 'instead') || (t.w === 'than' && prev === 'rather');
  return NEGATORS.has(t.w) || instead;
}

/** Marks the words after a negator, up to a mark, "but" or 5 words. */
function markScope(tokens: Token[], from: number): void {
  let counted = 0;
  for (let j = from + 1; j < tokens.length && counted < NEG_SCOPE_WORDS; j++) {
    const n = tokens[j];
    if (n === undefined || n.sep || n.w === 'but') return;
    n.neg = true;
    counted++;
  }
}

/** A "not" reaches to the next mark, to "but", or 5 words. `instead of` and `rather than` too. */
export function markNegation(tokens: Token[]): void {
  tokens.forEach((_, i) => {
    if (opensScope(tokens, i)) markScope(tokens, i);
  });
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

export const words = (ts: readonly Token[]): string => ts.map((t) => t.w).join(' ');
