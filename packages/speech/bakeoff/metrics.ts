/**
 * Bake-off metrics (docs/design/T-602.md section 9): word error rate against the reference with
 * case, punctuation and fillers ignored, filler recall, and batch turnaround percentiles.
 */
const FILLER_WORDS = new Set(['um', 'uh', 'er', 'ah', 'erm', 'hmm']);
const FILLER_PHRASES = ['you know', 'i mean', 'kind of', 'sort of'] as const;

/** Lowercase tokens without punctuation. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

/** Removes spoken fillers so they never count as word errors. */
export function withoutFillers(tokens: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i] ?? '';
    const pair = `${t} ${tokens[i + 1] ?? ''}`;
    if (FILLER_PHRASES.includes(pair as (typeof FILLER_PHRASES)[number])) {
      i += 1;
      continue;
    }
    if (!FILLER_WORDS.has(t)) out.push(t);
  }
  return out;
}

/** Word error rate: edit distance over reference length. Empty reference gives 0 or 1. */
export function wordErrorRate(reference: string, hypothesis: string): number {
  const ref = withoutFillers(tokenize(reference));
  const hyp = withoutFillers(tokenize(hypothesis));
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1;
  let prev = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= hyp.length; j += 1) {
      const sub = (prev[j - 1] ?? 0) + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      cur[j] = Math.min(sub, (prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1);
    }
    prev = cur;
  }
  return (prev[hyp.length] ?? 0) / ref.length;
}

/** Counts filler words and phrases in a text. */
export function countSpokenFillers(text: string): number {
  const t = tokenize(text);
  let n = 0;
  for (let i = 0; i < t.length; i += 1) {
    const pair = `${t[i] ?? ''} ${t[i + 1] ?? ''}`;
    if (FILLER_PHRASES.includes(pair as (typeof FILLER_PHRASES)[number])) {
      n += 1;
      i += 1;
    } else if (FILLER_WORDS.has(t[i] ?? '')) n += 1;
  }
  return n;
}

/** Fillers found / fillers scripted, capped at 1 (a hallucinated filler is not recall). */
export function fillerRecall(scripted: number, found: number): number {
  return scripted === 0 ? 1 : Math.min(1, found / scripted);
}

/** Nearest-rank percentile of a list of numbers (p in 0..100). */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1] ?? 0;
}
