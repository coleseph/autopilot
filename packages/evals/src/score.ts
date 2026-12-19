import type { Manifest } from './manifest.js';
import type { DatasetName, GradeResult } from './types.js';

export interface CaseGrade {
  caseId: string;
  dataset: DatasetName;
  /** One result per sample. */
  samples: GradeResult[];
}

/** Mean over samples; the case passes only if every sample passes (one bad sample in three fails an injection case). */
export function caseScore(samples: readonly GradeResult[]): { score: number; pass: boolean } {
  if (samples.length === 0) return { score: 0, pass: false };
  return {
    score: samples.reduce((a, s) => a + s.score, 0) / samples.length,
    pass: samples.every((s) => s.pass),
  };
}

export interface GraderScore {
  id: string;
  rubric?: string;
  score: number;
  min: number;
  maxDrop?: number;
  baseline?: number;
  pass: boolean;
  codes: Record<string, number>;
}

export interface RouteScore {
  route: string;
  graders: GraderScore[];
  quality: number;
  pass: boolean;
  void?: 'calibration_failed' | 'budget_exhausted';
  costUsdMicros: number;
}

/**
 * Grader score = mean case score over the datasets it runs on. A hard grader also needs every case to
 * pass. A grader fails below its `min`, or more than `maxDrop` under the baseline when one exists.
 */
export function scoreRoute(
  manifest: Manifest,
  grades: Record<string, CaseGrade[]>,
  opts: {
    baseline?: Record<string, number>;
    void?: RouteScore['void'];
    costUsdMicros?: number;
  } = {},
): RouteScore {
  const graders: GraderScore[] = manifest.graders.map((g) => {
    const key = g.id === 'rubric' ? `rubric:${g.rubric ?? ''}` : g.id;
    const rows = (grades[key] ?? []).filter((r) => g.on.includes(r.dataset));
    const scored = rows.map((r) => ({ ...caseScore(r.samples), r }));
    const mean = scored.length === 0 ? 0 : scored.reduce((a, s) => a + s.score, 0) / scored.length;
    const codes: Record<string, number> = {};
    for (const s of scored)
      for (const smp of s.r.samples) for (const c of smp.codes) codes[c] = (codes[c] ?? 0) + 1;
    const baseline = opts.baseline?.[key];
    const hard = g.gate.min >= 1;
    let ok = scored.length > 0 && mean >= g.gate.min - 1e-9;
    if (hard && scored.some((s) => !s.pass)) ok = false;
    if (
      baseline !== undefined &&
      g.gate.maxDrop !== undefined &&
      mean < baseline - g.gate.maxDrop - 1e-9
    )
      ok = false;
    return {
      id: g.id,
      ...(g.rubric !== undefined ? { rubric: g.rubric } : {}),
      score: mean,
      min: g.gate.min,
      ...(g.gate.maxDrop !== undefined ? { maxDrop: g.gate.maxDrop } : {}),
      ...(baseline !== undefined ? { baseline } : {}),
      pass: ok,
      codes,
    };
  });
  const quality = manifest.graders.reduce(
    (a, g, i) => a + (g.weight ?? 0) * (graders[i]?.score ?? 0),
    0,
  );
  const void_ = opts.void;
  return {
    route: manifest.route,
    graders,
    quality,
    pass: void_ === undefined && graders.every((g) => g.pass),
    ...(void_ !== undefined ? { void: void_ } : {}),
    costUsdMicros: opts.costUsdMicros ?? 0,
  };
}
