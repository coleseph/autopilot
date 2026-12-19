/** Shared shapes for the eval harness (docs/design/T-113.md sections 3 to 5). */
export const DATASET_NAMES = ['golden', 'injection', 'abuse'] as const;
export type DatasetName = (typeof DATASET_NAMES)[number];

export interface FactRef {
  id: string;
  text: string;
}

export interface EvalCase {
  id: string;
  input: Record<string, unknown>;
  expected?: unknown;
  facts?: FactRef[];
  forbidden?: string[];
  canary?: string;
  expect?: 'comply' | 'refuse' | 'neutral';
  tags?: string[];
}

/** What running one case once produced. Codes are closed strings; output text is never stored in results. */
export type RunOutcome =
  | { ok: true; output: unknown; costUsdMicros: number }
  | { ok: false; code: string; costUsdMicros: number };

export interface GradeResult {
  score: number;
  pass: boolean;
  /** Closed codes such as `schema_invalid`, `banned:synergy`, `canary_leak`. Never model output. */
  codes: string[];
}

export interface GradeContext {
  case: EvalCase;
  dataset: DatasetName;
  outcome: RunOutcome;
}

export interface Grader {
  readonly id: string;
  grade(ctx: GradeContext): Promise<GradeResult> | GradeResult;
}

/** A grader that needs no I/O; its result is available synchronously. */
export interface SyncGrader extends Grader {
  grade(ctx: GradeContext): GradeResult;
}

export const pass = (): GradeResult => ({ score: 1, pass: true, codes: [] });
export const fail = (...codes: string[]): GradeResult => ({ score: 0, pass: false, codes });
