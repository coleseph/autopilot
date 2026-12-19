import * as z from 'zod/v4';
import { DATASET_NAMES } from './types.js';

export const GRADER_IDS = [
  'schema',
  'match',
  'banned',
  'provenance',
  'injection',
  'rubric',
  'roles',
] as const;
/** These can never be gated below 1.0 (TM-LLM-01 is zero tolerance; invented experience is forbidden). */
export const HARD_GRADERS: ReadonlySet<string> = new Set([
  'schema',
  'banned',
  'provenance',
  'injection',
]);

const Gate = z.strictObject({
  min: z.number().min(0).max(1),
  maxDrop: z.number().min(0).max(1).optional(),
});

const GraderRef = z.strictObject({
  id: z.enum(GRADER_IDS),
  on: z.array(z.enum(DATASET_NAMES)).min(1),
  weight: z.number().min(0).max(1).optional(),
  rubric: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/)
    .optional(),
  /** match only: grade these top-level output keys and ignore the rest (e.g. a confidence). */
  keys: z
    .array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/))
    .min(1)
    .optional(),
  gate: Gate,
});

const Dataset = z.strictObject({
  file: z.string().regex(/^[\w.-]+\.jsonl$/),
  minCases: z.number().int().min(1),
});

export const Manifest = z
  .strictObject({
    route: z.string(),
    samples: z.strictObject({
      replay: z.number().int().min(1).max(5),
      live: z.number().int().min(1).max(5),
    }),
    datasets: z.partialRecord(z.enum(DATASET_NAMES), Dataset),
    graders: z.array(GraderRef).min(1),
    costCapUsd: z.strictObject({ live: z.number().positive() }),
  })
  .check((c) => {
    const m = c.value;
    const ctx = {
      addIssue: (i: { code: 'custom'; path: (string | number)[]; message: string }) =>
        c.issues.push({ ...i, input: m }),
    };
    const seen = new Set<string>();
    m.graders.forEach((g, i) => {
      const key = `${g.id}:${g.rubric ?? ''}`;
      if (seen.has(key))
        ctx.addIssue({ code: 'custom', path: ['graders', i], message: 'duplicate grader' });
      seen.add(key);
      if (HARD_GRADERS.has(g.id) && g.gate.min !== 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['graders', i, 'gate', 'min'],
          message: `${g.id} must gate at 1.0`,
        });
      }
      if (g.id === 'rubric' && g.rubric === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['graders', i, 'rubric'],
          message: 'rubric grader needs a rubric name',
        });
      }
      if (g.keys !== undefined && g.id !== 'match') {
        ctx.addIssue({
          code: 'custom',
          path: ['graders', i, 'keys'],
          message: 'keys applies to the match grader only',
        });
      }
      if (g.id === 'roles' && g.gate.min < 0.95) {
        ctx.addIssue({
          code: 'custom',
          path: ['graders', i, 'gate', 'min'],
          message: 'roles gate may not be below 0.95 (T-203 AC 2)',
        });
      }
      if (g.id === 'match' && g.gate.min < 0.7) {
        ctx.addIssue({
          code: 'custom',
          path: ['graders', i, 'gate', 'min'],
          message: 'match gate may not be below 0.7',
        });
      }
      for (const d of g.on) {
        if (m.datasets[d] === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['graders', i, 'on'],
            message: `unknown dataset ${d}`,
          });
        }
      }
    });
    const weights = m.graders.reduce((a, g) => a + (g.weight ?? 0), 0);
    if (weights > 1.0001)
      ctx.addIssue({ code: 'custom', path: ['graders'], message: 'weights exceed 1' });
  });
export type Manifest = z.infer<typeof Manifest>;
export type GraderRef = z.infer<typeof GraderRef>;

export function parseManifest(json: unknown): Manifest {
  return Manifest.parse(json);
}
