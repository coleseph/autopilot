/**
 * Exemplar nearest-neighbour stage (doc 04 section 7 step 3).
 *
 * `ExemplarIndex` is the seam: T-308 plugs Voyage 4-lite embeddings in behind it. Until then the
 * default index is a deterministic TF-IDF cosine over character trigrams and words, which only
 * scores near-paraphrases highly. Thresholds belong to the index, since every scorer has its own
 * scale, and must be recalibrated against the labelled set when the scorer changes.
 */
export interface Neighbour {
  readonly intent: string;
  readonly score: number;
}

export interface ExemplarIndex {
  /** Best score per intent, highest first, at most `k` intents. */
  nearest(normalized: string, k: number): readonly Neighbour[];
  readonly thresholds: SimilarityThresholds;
}

export interface SimilarityThresholds {
  /** Accept a standard intent at or above this score (doc 04: 0.90). */
  readonly accept: number;
  /** Risky intents need a near-duplicate of a reviewed exemplar. */
  readonly acceptRisky: number;
  /** The best intent must beat the runner-up by this much. */
  readonly margin: number;
}

export const TRIGRAM_THRESHOLDS: SimilarityThresholds = {
  accept: 0.9,
  acceptRisky: 0.97,
  margin: 0.05,
};

type Vector = Map<string, number>;

function features(text: string): string[] {
  const padded = ` ${text} `;
  const out: string[] = [];
  for (let i = 0; i + 3 <= padded.length; i += 1) out.push(`c:${padded.slice(i, i + 3)}`);
  for (const w of text.split(' ')) if (w) out.push(`w:${w}`);
  return out;
}

function counts(items: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const f of items) m.set(f, (m.get(f) ?? 0) + 1);
  return m;
}

function norm(v: Vector): number {
  let s = 0;
  for (const x of v.values()) s += x * x;
  return Math.sqrt(s);
}

function cosine(a: Vector, b: Vector): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [k, x] of small) dot += x * (large.get(k) ?? 0);
  const d = norm(a) * norm(b);
  return d === 0 ? 0 : dot / d;
}

export interface Exemplar {
  readonly intent: string;
  /** Already normalized. */
  readonly text: string;
}

export function createTrigramIndex(
  exemplars: readonly Exemplar[],
  thresholds: SimilarityThresholds = TRIGRAM_THRESHOLDS,
): ExemplarIndex {
  const docs = exemplars.map((e) => ({ intent: e.intent, tf: counts(features(e.text)) }));
  const df = new Map<string, number>();
  for (const d of docs) for (const f of d.tf.keys()) df.set(f, (df.get(f) ?? 0) + 1);
  const n = docs.length;
  const idf = (f: string): number => Math.log((n + 1) / ((df.get(f) ?? 0) + 1)) + 1;
  const weigh = (tf: Map<string, number>): Vector => {
    const v: Vector = new Map();
    for (const [f, c] of tf) v.set(f, c * idf(f));
    return v;
  };
  const vectors = docs.map((d) => ({ intent: d.intent, v: weigh(d.tf) }));
  return {
    thresholds,
    nearest(normalized, k) {
      if (!normalized) return [];
      const q = weigh(counts(features(normalized)));
      const best = new Map<string, number>();
      for (const { intent, v } of vectors) {
        const s = cosine(q, v);
        if (s > (best.get(intent) ?? -1)) best.set(intent, s);
      }
      return [...best]
        .map(([intent, score]) => ({ intent, score }))
        .sort((a, b) => b.score - a.score)
        .slice(0, k);
    },
  };
}
