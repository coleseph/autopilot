import { describe, expect, it } from 'vitest';
import {
  createMatcher,
  MODEL_THRESHOLD,
  type ModelCandidate,
  type ModelClassifier,
} from '../matcher.js';
import { createTrigramIndex, type ExemplarIndex } from '../similarity.js';
import { taxonomyExemplars } from '../exemplars.js';
import { TAXONOMY } from '../taxonomy/index.js';

function scripted(out: { intent: string; confidence: number } | Error) {
  const seen: { question: string; candidates: readonly ModelCandidate[] }[] = [];
  const model: ModelClassifier = {
    classify(question, candidates) {
      seen.push({ question, candidates });
      return out instanceof Error ? Promise.reject(out) : Promise.resolve(out);
    },
  };
  return { model, seen };
}

const index = createTrigramIndex(taxonomyExemplars(TAXONOMY));
const OUTSIDE = 'Which team at the company are you most excited about?';

describe('matcher pipeline', () => {
  it('lexicon hits come first at 0.99 and never call the model', async () => {
    const { model, seen } = scripted({ intent: 'email', confidence: 1 });
    const m = await createMatcher({ taxonomy: TAXONOMY, index, model }).match('Veteran Status*');
    expect(m).toMatchObject({
      kind: 'matched',
      intent: 'veteran_status',
      method: 'lexicon',
      confidence: 0.99,
    });
    expect(seen).toHaveLength(0);
  });

  it('a question that names two intents is unknown and never reaches the model', async () => {
    const { model, seen } = scripted({ intent: 'email', confidence: 1 });
    const matcher = createMatcher({ taxonomy: TAXONOMY, index, model });
    for (const q of [
      'Are you authorized to work in the US, and will you require sponsorship?',
      'What is your gender and race?',
      'Are you legally able to work in the EU and do you need relocation support?',
    ]) {
      expect(await matcher.match(q), q).toMatchObject({
        kind: 'unknown',
        reason: 'ambiguous_lexicon',
      });
    }
    expect(seen).toHaveLength(0);
  });

  it('sends only standard intents to the model', async () => {
    const { model, seen } = scripted({ intent: 'unknown', confidence: 0.9 });
    await createMatcher({ taxonomy: TAXONOMY, index, model }).match(OUTSIDE);
    const keys = seen[0]?.candidates.map((c) => c.key) ?? [];
    expect(keys.length).toBeGreaterThan(20);
    for (const k of keys) expect(TAXONOMY.find((d) => d.key === k)?.risk).toBe('standard');
  });

  it.each([
    [{ intent: 'eeo_race', confidence: 0.99 }, 'model_risky_refused'],
    [{ intent: 'made_up_intent', confidence: 0.99 }, 'model_risky_refused'],
    [{ intent: 'unknown', confidence: 0.99 }, 'model_unknown'],
    [{ intent: 'why_this_role', confidence: MODEL_THRESHOLD - 0.01 }, 'below_threshold'],
    [{ intent: 'why_this_role', confidence: Number.NaN }, 'below_threshold'],
    [new Error('budget_exceeded'), 'model_error'],
  ] as const)('model output %j is unknown (%s)', async (out, reason) => {
    const { model } = scripted(out);
    const m = await createMatcher({ taxonomy: TAXONOMY, index, model }).match(OUTSIDE);
    expect(m).toMatchObject({ kind: 'unknown', reason });
  });

  it('accepts a standard model pick at or above the threshold', async () => {
    const { model } = scripted({ intent: 'why_this_role', confidence: MODEL_THRESHOLD });
    const m = await createMatcher({ taxonomy: TAXONOMY, index, model }).match(OUTSIDE);
    expect(m).toMatchObject({ kind: 'matched', intent: 'why_this_role', method: 'model' });
  });

  it('without a model, an unplaced question is unknown (no_model)', async () => {
    const m = await createMatcher({ taxonomy: TAXONOMY, index }).match(OUTSIDE);
    expect(m).toMatchObject({ kind: 'unknown', reason: 'no_model' });
  });

  it('empty text is unknown', async () => {
    expect(await createMatcher({ taxonomy: TAXONOMY, index }).match(' *** ')).toMatchObject({
      kind: 'unknown',
      reason: 'empty',
    });
  });

  describe('similarity stage', () => {
    const fixed = (intent: string, score: number, second = 0): ExemplarIndex => ({
      thresholds: { accept: 0.9, acceptRisky: 0.97, margin: 0.05 },
      nearest: () => [
        { intent, score },
        { intent: 'other', score: second },
      ],
    });
    it('accepts a standard intent at 0.90 with margin', async () => {
      const m = await createMatcher({
        taxonomy: TAXONOMY,
        index: fixed('why_this_role', 0.9),
      }).match(OUTSIDE);
      expect(m).toMatchObject({ kind: 'matched', method: 'embedding', intent: 'why_this_role' });
    });
    it('needs 0.97 for a risky intent', async () => {
      const low = await createMatcher({ taxonomy: TAXONOMY, index: fixed('eeo_race', 0.96) }).match(
        OUTSIDE,
      );
      expect(low.kind).toBe('unknown');
      const high = await createMatcher({
        taxonomy: TAXONOMY,
        index: fixed('eeo_race', 0.98),
      }).match(OUTSIDE);
      expect(high).toMatchObject({ kind: 'matched', intent: 'eeo_race' });
    });
    it('rejects a near tie', async () => {
      const m = await createMatcher({
        taxonomy: TAXONOMY,
        index: fixed('why_this_role', 0.95, 0.93),
      }).match(OUTSIDE);
      expect(m.kind).toBe('unknown');
    });
  });

  it('the trigram index scores a near-paraphrase of an exemplar above 0.9 and unrelated text low', () => {
    const near = index.nearest('what are your preferred pronouns', 1)[0];
    expect(near?.intent).toBe('pronouns');
    const far = index.nearest('describe your favourite data structure', 1)[0];
    expect(far?.score ?? 0).toBeLessThan(0.6);
  });
});
