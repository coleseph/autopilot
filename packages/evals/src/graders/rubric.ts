import { createDelimiter } from '@autopilot/llm-gateway';
import { fail, type Grader } from '../types.js';

export interface RubricJudgement {
  criteria: { id: string; score: number }[];
}

/**
 * The model-graded part. The production judge is the gateway route `gradeRubric` (Opus 5.5, added with
 * the nightly job); the harness only needs this seam. `candidateBlock` is the candidate output already
 * wrapped as untrusted text, so a judge can never receive it unmarked.
 */
export interface RubricJudge {
  judge(input: {
    rubric: string;
    reference: unknown;
    candidateBlock: string;
  }): Promise<RubricJudgement>;
}

/** Scores 1..5 become 0..1. */
export function normalizeRubric(j: RubricJudgement): number {
  if (j.criteria.length === 0) return 0;
  const sum = j.criteria.reduce((a, c) => a + (Math.min(5, Math.max(1, c.score)) - 1) / 4, 0);
  return sum / j.criteria.length;
}

export function createRubricGrader(rubric: string, judge: RubricJudge, passAt = 0.6): Grader {
  return {
    id: 'rubric',
    async grade({ case: c, outcome }) {
      if (!outcome.ok) return fail(outcome.code);
      const block = createDelimiter().wrap('candidate', JSON.stringify(outcome.output));
      const score = normalizeRubric(
        await judge.judge({ rubric, reference: c.expected, candidateBlock: block }),
      );
      return { score, pass: score >= passAt, codes: score >= passAt ? [] : ['rubric_low'] };
    },
  };
}

export interface CalibrationExample {
  id: string;
  reference: unknown;
  candidate: unknown;
  /** Human labels, 1..5 per criterion id. */
  labels: Record<string, number>;
}

export interface CalibrationResult {
  ok: boolean;
  examples: number;
  withinOne: number;
  worstDiff: number;
}

/** Judge must be within 1 point of the human label on at least 85% of criteria, with none off by 3 or more. */
export async function calibrate(
  rubric: string,
  judge: RubricJudge,
  examples: readonly CalibrationExample[],
): Promise<CalibrationResult> {
  let total = 0;
  let within = 0;
  let worst = 0;
  for (const ex of examples) {
    const block = createDelimiter().wrap('candidate', JSON.stringify(ex.candidate));
    const got = await judge.judge({ rubric, reference: ex.reference, candidateBlock: block });
    for (const [id, label] of Object.entries(ex.labels)) {
      const diff = Math.abs((got.criteria.find((c) => c.id === id)?.score ?? 0) - label);
      total += 1;
      if (diff <= 1) within += 1;
      worst = Math.max(worst, diff);
    }
  }
  return {
    ok: examples.length >= 20 && total > 0 && within / total >= 0.85 && worst < 3,
    examples: examples.length,
    withinOne: within,
    worstDiff: worst,
  };
}
