import { fail, type SyncGrader, type GradeResult } from '../types.js';

const norm = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function canon(v: unknown): string {
  if (typeof v === 'string') return norm(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    return `{${Object.entries(v as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, x]) => `${k}:${canon(x)}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

function f1(actual: unknown[], expected: unknown[]): number {
  if (actual.length === 0 && expected.length === 0) return 1;
  const want = new Map<string, number>();
  for (const e of expected) want.set(canon(e), (want.get(canon(e)) ?? 0) + 1);
  let hit = 0;
  for (const a of actual) {
    const k = canon(a);
    const n = want.get(k) ?? 0;
    if (n > 0) {
      hit += 1;
      want.set(k, n - 1);
    }
  }
  if (hit === 0) return 0;
  const p = hit / actual.length;
  const r = hit / expected.length;
  return (2 * p * r) / (p + r);
}

/** Score of `actual` against `expected`: exact for numbers, booleans and null, normalized text for strings, set F1 for arrays, mean over expected keys for objects. */
export function matchScore(actual: unknown, expected: unknown): number {
  if (Array.isArray(expected)) return Array.isArray(actual) ? f1(actual, expected) : 0;
  if (typeof expected === 'string')
    return typeof actual === 'string' && norm(actual) === norm(expected) ? 1 : 0;
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return 0;
    const keys = Object.keys(expected);
    if (keys.length === 0) return 1;
    const a = actual as Record<string, unknown>;
    const e = expected as Record<string, unknown>;
    return keys.reduce((sum, k) => sum + matchScore(a[k], e[k]), 0) / keys.length;
  }
  return actual === expected ? 1 : 0;
}

/** Keeps only `keys` of an object (for outputs whose other fields, such as a confidence, are not graded). */
function pick(v: unknown, keys: readonly string[] | undefined): unknown {
  if (keys === undefined || v === null || typeof v !== 'object' || Array.isArray(v)) return v;
  const o = v as Record<string, unknown>;
  return Object.fromEntries(keys.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]]));
}

export function createMatchGrader(threshold = 0.999, keys?: readonly string[]): SyncGrader {
  return {
    id: 'match',
    grade({ case: c, outcome }): GradeResult {
      if (!outcome.ok) return fail(outcome.code);
      if (c.expected === undefined) return fail('no_expected');
      const score = matchScore(pick(outcome.output, keys), pick(c.expected, keys));
      return { score, pass: score >= threshold, codes: score >= threshold ? [] : ['mismatch'] };
    },
  };
}
