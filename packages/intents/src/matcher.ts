/**
 * The matcher pipeline (doc 04 section 7): lexicon, then exemplar similarity, then the model,
 * then unknown. Each stage may only return an intent it is allowed to: risky intents come from
 * the lexicon or from a near-duplicate of a reviewed exemplar, never from the model.
 */
import { createLexicon, LEXICON_CONFIDENCE, type Lexicon } from './lexicon.js';
import { normalizeQuestion, type NormalizeOptions } from './normalize.js';
import type { ExemplarIndex, Neighbour } from './similarity.js';
import type { IntentDef, IntentMatch } from './types.js';

/** Doc 04 section 7 step 4: accept the model's pick at or above this confidence. */
export const MODEL_THRESHOLD = 0.85;

export interface ModelCandidate {
  readonly key: string;
  readonly label: string;
}

export interface ModelClassifier {
  /** Returns a candidate key or "unknown". May throw; the matcher treats that as unknown. */
  classify(
    question: string,
    candidates: readonly ModelCandidate[],
  ): Promise<{ intent: string; confidence: number }>;
}

export interface MatcherDeps {
  readonly taxonomy: readonly IntentDef[];
  readonly index: ExemplarIndex;
  readonly model?: ModelClassifier;
}

export type MatchResult = IntentMatch & { readonly normalized: string };

export interface Matcher {
  match(question: string, options?: NormalizeOptions): Promise<MatchResult>;
}

function bySimilarity(
  neighbours: readonly Neighbour[],
  index: ExemplarIndex,
  riskOf: (key: string) => boolean,
): IntentMatch | null {
  const [top, second] = neighbours;
  if (!top) return null;
  const margin = top.score - (second?.score ?? 0);
  const floor = riskOf(top.intent) ? index.thresholds.acceptRisky : index.thresholds.accept;
  if (top.score < floor || margin < index.thresholds.margin) return null;
  return { kind: 'matched', intent: top.intent, confidence: top.score, method: 'embedding' };
}

async function byModel(
  model: ModelClassifier,
  question: string,
  candidates: readonly ModelCandidate[],
): Promise<IntentMatch> {
  let out: { intent: string; confidence: number };
  try {
    out = await model.classify(question, candidates);
  } catch {
    return { kind: 'unknown', reason: 'model_error' };
  }
  if (out.intent === 'unknown') return { kind: 'unknown', reason: 'model_unknown' };
  if (!candidates.some((c) => c.key === out.intent)) {
    return { kind: 'unknown', reason: 'model_risky_refused' };
  }
  if (!(out.confidence >= MODEL_THRESHOLD)) return { kind: 'unknown', reason: 'below_threshold' };
  return { kind: 'matched', intent: out.intent, confidence: out.confidence, method: 'model' };
}

export function createMatcher(deps: MatcherDeps): Matcher {
  const lexicon: Lexicon = createLexicon(deps.taxonomy);
  const risk = new Map(deps.taxonomy.map((d) => [d.key, d.risk === 'risky']));
  const riskOf = (key: string): boolean => risk.get(key) ?? true;
  // The model only ever sees standard intents; a risky pick is impossible by construction and
  // refused again above if it appears anyway.
  const candidates = deps.taxonomy
    .filter((d) => d.risk === 'standard')
    .map((d) => ({ key: d.key, label: d.label }));

  return {
    async match(question, options) {
      const normalized = normalizeQuestion(question, options);
      const done = (m: IntentMatch): MatchResult => ({ ...m, normalized });
      if (!normalized) return done({ kind: 'unknown', reason: 'empty' });

      const lex = lexicon.match(normalized);
      if (lex.kind === 'hit') {
        return done({
          kind: 'matched',
          intent: lex.intent,
          confidence: LEXICON_CONFIDENCE,
          method: 'lexicon',
        });
      }
      // A question that names two intents asks two things: never guess between them.
      if (lex.kind === 'ambiguous') return done({ kind: 'unknown', reason: 'ambiguous_lexicon' });

      const sim = bySimilarity(deps.index.nearest(normalized, 2), deps.index, riskOf);
      if (sim) return done(sim);

      if (!deps.model) return done({ kind: 'unknown', reason: 'no_model' });
      return done(await byModel(deps.model, question.slice(0, 2_000), candidates));
    },
  };
}
