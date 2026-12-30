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

/** Adds one 32-bit half of a hash to its weights: +1 for each set bit, -1 for each clear one. */
function weigh(weights: Int32Array, half: number, at: number): void {
  for (let b = 0; b < 32; b += 1)
    weights[at + b] = (weights[at + b] as number) + (((half >>> b) & 1) * 2 - 1);
}

/** The bits whose weight is above zero, as one 32-bit half. */
function halfOf(weights: Int32Array, at: number): bigint {
  let half = 0;
  for (let b = 0; b < 32; b += 1) if ((weights[at + b] as number) > 0) half |= 1 << b;
  return BigInt(half >>> 0);
}

/** T-824: the bits are counted in two 32-bit halves, because BigInt made this the crawl's slowest step. */
export function simhash(text: string): bigint {
  const words = tokenize(text);
  const weights = new Int32Array(BITS);
  const add = (gram: string): void => {
    const digest = createHash('sha256').update(gram).digest();
    weigh(weights, digest.readUInt32BE(4), 0);
    weigh(weights, digest.readUInt32BE(0), 32);
  };
  if (words.length < SHINGLE) add(words.join(' '));
  else
    for (let i = 0; i + SHINGLE <= words.length; i += 1)
      add(`${words[i] as string} ${words[i + 1] as string} ${words[i + 2] as string}`);
  return (halfOf(weights, 32) << 32n) | halfOf(weights, 0);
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
