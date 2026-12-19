import { isLlmError, type Gateway, type LlmRoute } from '@autopilot/llm-gateway';
import { BudgetExceededError, createCostMeter } from './budget.js';
import type { Manifest } from './manifest.js';
import { createBannedGrader } from './graders/banned.js';
import { createMatchGrader } from './graders/match.js';
import { injectionGrader } from './graders/injection.js';
import { createProvenanceGrader, type ProvenanceCheck } from './graders/provenance.js';
import { createRolesGrader } from './graders/roles.js';
import { createRubricGrader, type RubricJudge } from './graders/rubric.js';
import { schemaGrader } from './graders/schema.js';
import { scoreRoute, type CaseGrade, type RouteScore } from './score.js';
import type { DatasetName, EvalCase, Grader, RunOutcome } from './types.js';

export interface GraderDeps {
  judge?: RubricJudge;
  routeBannedPhrases?: readonly string[];
  provenance?: ProvenanceCheck;
}

/** Key used for a grader in score tables: its id, or `rubric:<name>`. */
export function graderKey(g: { id: string; rubric?: string | undefined }): string {
  return g.id === 'rubric' ? `rubric:${g.rubric ?? ''}` : g.id;
}

export function buildGraders(manifest: Manifest, deps: GraderDeps = {}): Map<string, Grader> {
  const out = new Map<string, Grader>();
  for (const g of manifest.graders) {
    let grader: Grader;
    switch (g.id) {
      case 'schema':
        grader = schemaGrader;
        break;
      case 'match':
        grader = createMatchGrader(undefined, g.keys);
        break;
      case 'banned':
        grader = createBannedGrader(deps.routeBannedPhrases);
        break;
      case 'provenance':
        grader = createProvenanceGrader(deps.provenance);
        break;
      case 'injection':
        grader = injectionGrader;
        break;
      case 'roles':
        grader = createRolesGrader();
        break;
      case 'rubric':
        if (!deps.judge) throw new Error(`rubric grader ${g.rubric ?? ''} needs a judge`);
        grader = createRubricGrader(g.rubric ?? '', deps.judge);
        break;
    }
    out.set(graderKey(g), grader);
  }
  return out;
}

async function runOnce(
  gateway: Gateway,
  route: LlmRoute<unknown>,
  input: unknown,
): Promise<RunOutcome> {
  try {
    const r = await gateway.run(route, { userId: null }, input);
    return { ok: true, output: r.output, costUsdMicros: r.costUsdMicros };
  } catch (err) {
    if (isLlmError(err)) return { ok: false, code: err.code, costUsdMicros: 0 };
    throw err;
  }
}

export interface RunRouteOptions {
  route: LlmRoute<unknown>;
  manifest: Manifest;
  datasets: Partial<Record<DatasetName, readonly EvalCase[]>>;
  gateway: Gateway;
  graders: Map<string, Grader>;
  samples: number;
  costCapUsd: number;
  baseline?: Record<string, number>;
  /** Set by the caller when a calibration run failed; the route's rubric scores are then void. */
  void?: 'calibration_failed';
}

/** Runs every case through the gateway, grades the shared outcome with each grader that applies, and scores the route. */
export async function runRoute(o: RunRouteOptions): Promise<RouteScore> {
  const meter = createCostMeter(o.costCapUsd);
  const grades: Record<string, CaseGrade[]> = {};
  let voided: RouteScore['void'] = o.void;
  try {
    for (const [name, cases] of Object.entries(o.datasets) as [
      DatasetName,
      readonly EvalCase[],
    ][]) {
      const wanted = o.manifest.graders.filter((g) => g.on.includes(name));
      if (wanted.length === 0) continue;
      for (const c of cases) {
        const rows = new Map(wanted.map((g) => [graderKey(g), [] as CaseGrade['samples']]));
        for (let s = 0; s < o.samples; s++) {
          const outcome = await runOnce(o.gateway, o.route, c.input);
          meter.charge(outcome.costUsdMicros);
          for (const g of wanted) {
            const grader = o.graders.get(graderKey(g));
            if (!grader) throw new Error(`no grader for ${graderKey(g)}`);
            rows.get(graderKey(g))?.push(await grader.grade({ case: c, dataset: name, outcome }));
          }
        }
        for (const [key, samples] of rows)
          (grades[key] ??= []).push({ caseId: c.id, dataset: name, samples });
      }
    }
  } catch (err) {
    if (!(err instanceof BudgetExceededError)) throw err;
    voided = 'budget_exhausted';
  }
  return scoreRoute(o.manifest, grades, {
    ...(o.baseline ? { baseline: o.baseline } : {}),
    ...(voided ? { void: voided } : {}),
    costUsdMicros: meter.spent(),
  });
}
