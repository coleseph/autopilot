/**
 * The embedding half of the blocked-question check (T-968 D5): rewordings the lexicon misses. This
 * file holds the examples and the decision; the vectors come from the llm-gateway embedder in the
 * listing worker, over job text only.
 */
import { TAXONOMY } from '../taxonomy/index.js';
import { placeApplies, QUESTION_RULES, type QuestionRule } from './question-rules.js';

/** At or above this the wording means the blocked question, as in the matcher (doc 04 section 7). */
export const SAME_QUESTION = 0.9;
/** From here up to SAME_QUESTION a person looks at it (design D5). */
export const NEAR_QUESTION = 0.75;

export interface RuleExample {
  readonly rule: string;
  readonly text: string;
}

/** Every example wording of the register's rules: the taxonomy's own, and the rule's. */
export const RULE_EXAMPLES: readonly RuleExample[] = QUESTION_RULES.flatMap((r) =>
  [
    ...TAXONOMY.filter((d) => r.intents.includes(d.key)).flatMap((d) => d.exemplars),
    ...(r.examples ?? []),
  ].map((text) => ({ rule: r.code, text })),
);

export type NearVerdict = {
  readonly kind: 'blocked' | 'flagged' | 'near';
  readonly rule: string;
} | null;

const RULES = new Map(QUESTION_RULES.map((r) => [r.code, r]));
const blocksAt = (r: QuestionRule, places: readonly string[]) =>
  r.action === 'block' || (r.places ?? []).some((p) => placeApplies(p, places));

/**
 * The verdict for one question from its similarity to every example, in the order of
 * RULE_EXAMPLES. A blocked rule wins over a flagged one, and the closest example within each. A near
 * miss counts only for a rule that blocks in the job's places.
 */
export function nearVerdict(scores: readonly number[], places: readonly string[]): NearVerdict {
  if (scores.length !== RULE_EXAMPLES.length || scores.some((s) => !Number.isFinite(s)))
    throw new Error('one finite score per example is needed');
  const best = new Map<string, number>();
  RULE_EXAMPLES.forEach((e, i) => {
    best.set(e.rule, Math.max(best.get(e.rule) ?? -1, scores[i] ?? -1));
  });
  const ranked = [...best].sort((a, b) => b[1] - a[1]);
  const isBlock = (code: string) => {
    const r = RULES.get(code);
    return r !== undefined && blocksAt(r, places);
  };
  const top = ranked.find(([code]) => isBlock(code));
  if (top !== undefined && top[1] >= SAME_QUESTION) return { kind: 'blocked', rule: top[0] };
  const flag = ranked.find(([code]) => !isBlock(code));
  if (flag !== undefined && flag[1] >= SAME_QUESTION) return { kind: 'flagged', rule: flag[0] };
  if (top !== undefined && top[1] >= NEAR_QUESTION) return { kind: 'near', rule: top[0] };
  return null;
}
