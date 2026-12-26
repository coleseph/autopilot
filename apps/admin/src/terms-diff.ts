/**
 * What changed between two stored copies of a terms page (T-953 part 2c). The watcher stores the page
 * as lower-cased text with its whitespace collapsed, so the difference is taken sentence by sentence
 * with a longest-common-subsequence walk. A page too large for that gets no difference: the operator
 * reads both copies at the terms URL instead.
 */
export interface TermsDiff {
  readonly removed: readonly string[];
  readonly added: readonly string[];
  /** True when the pages were too large to compare here. */
  readonly tooLarge: boolean;
}

/** Sentences compared per side; past this the table of the walk would not fit in memory. */
export const DIFF_MAX_SENTENCES = 1500;
/** Lines of difference shown per side. */
export const DIFF_SHOWN = 100;

const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.;:!?])\s+/u)
    .map((s) => s.trim())
    .filter((s) => s !== '');

/** Indexes of `a` and of `b` that are not part of the longest common subsequence. */
function uncommon(a: readonly string[], b: readonly string[]): { out: number[]; inn: number[] } {
  const w = b.length + 1;
  const table = new Uint16Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const down = table[(i + 1) * w + j] ?? 0;
      const right = table[i * w + j + 1] ?? 0;
      table[i * w + j] =
        a[i] === b[j] ? (table[(i + 1) * w + j + 1] ?? 0) + 1 : Math.max(down, right);
    }
  }
  const out: number[] = [];
  const inn: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * w + j] ?? 0) >= (table[i * w + j + 1] ?? 0)) {
      out.push(i);
      i += 1;
    } else {
      inn.push(j);
      j += 1;
    }
  }
  for (; i < a.length; i += 1) out.push(i);
  for (; j < b.length; j += 1) inn.push(j);
  return { out, inn };
}

export function diffTermsText(before: string, after: string): TermsDiff {
  const a = sentences(before);
  const b = sentences(after);
  if (a.length > DIFF_MAX_SENTENCES || b.length > DIFF_MAX_SENTENCES) {
    return { removed: [], added: [], tooLarge: true };
  }
  const { out, inn } = uncommon(a, b);
  return {
    removed: out.slice(0, DIFF_SHOWN).map((i) => a[i] ?? ''),
    added: inn.slice(0, DIFF_SHOWN).map((j) => b[j] ?? ''),
    tooLarge: false,
  };
}
