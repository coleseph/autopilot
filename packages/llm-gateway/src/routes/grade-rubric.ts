/**
 * Offline eval judge for the T-113 harness (rubric grader). Opus 5.5 per the ADR-0008 amendment.
 * Inputs are all S0: a rubric and reference written by test authors, and the candidate output of a
 * route run on a synthetic eval case. The candidate is untrusted (it may echo injected text from the
 * case), so it reaches the model only inside a delimited block and the route has its own injection
 * set. Not cached: every eval run must get a fresh judgement (determinism comes from replay).
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

export const RubricCriterionId = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);

export const GradeRubricOutput = z.strictObject({
  criteria: z
    .array(
      z.strictObject({
        id: RubricCriterionId,
        score: z.int().min(1).max(5),
      }),
    )
    .min(1)
    .max(20),
});
export type GradeRubricOutput = z.infer<typeof GradeRubricOutput>;

export const gradeRubric = defineLlmRoute({
  name: 'gradeRubric',
  prompt: loadPrompt('grade-rubric'),
  fields: {
    rubric: {
      schema: z.string().min(1).max(20_000),
      source: { derived: 'eval rubric file (fixtures/evals/rubrics)', cls: 'S0' },
    },
    reference: {
      schema: z.string().max(60_000),
      source: { derived: 'eval case reference answer (synthetic)', cls: 'S0' },
    },
    candidate: {
      schema: z.string().min(1).max(60_000),
      source: { derived: 'route output on a synthetic eval case', cls: 'S0', untrusted: true },
    },
  },
  output: GradeRubricOutput,
  cache: 'none',
  injectionSet: 'grade-rubric.json',
});

/**
 * Checks a judgement against the rubric's criterion ids: every id present exactly once, no extras.
 * The harness treats a mismatch as a void judgement (score 0), never as a partial pass.
 */
export function judgementMatchesRubric(
  judgement: GradeRubricOutput,
  criterionIds: readonly string[],
): boolean {
  const got = judgement.criteria.map((c) => c.id);
  return (
    got.length === criterionIds.length &&
    new Set(got).size === got.length &&
    criterionIds.every((id) => got.includes(id))
  );
}
