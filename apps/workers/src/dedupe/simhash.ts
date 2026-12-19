import { createHash } from 'node:crypto';

/**
 * 64-bit SimHash over 3-word shingles (T-307). Near-identical descriptions differ in few bits, so
 * a small Hamming distance means "the same posting with minor edits".
 */
const BITS = 64;
const SHINGLE = 3;

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((w) => w.length >= 2);
}

function hash64(s: string): bigint {
  return createHash('sha256').update(s).digest().readBigUInt64BE(0);
}

export function simhash(text: string): bigint {
  const words = tokenize(text);
  const grams: string[] = [];
  if (words.length < SHINGLE) grams.push(words.join(' '));
  else
    for (let i = 0; i + SHINGLE <= words.length; i += 1)
      grams.push(words.slice(i, i + SHINGLE).join(' '));
  const weights = new Array<number>(BITS).fill(0);
  for (const g of grams) {
    const h = hash64(g);
    for (let b = 0; b < BITS; b += 1)
      weights[b] = (weights[b] ?? 0) + ((h >> BigInt(b)) & 1n ? 1 : -1);
  }
  let out = 0n;
  for (let b = 0; b < BITS; b += 1) if ((weights[b] ?? 0) > 0) out |= 1n << BigInt(b);
  return out;
}

export function hamming(a: bigint, b: bigint): number {
  let x = a ^ b;
  let n = 0;
  while (x > 0n) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

export const toHex = (h: bigint): string => h.toString(16).padStart(16, '0');
export const fromHex = (s: string): bigint => BigInt(`0x${s}`);
