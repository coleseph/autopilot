import { readFileSync } from 'node:fs';
import * as z from 'zod/v4';
import type { LlmRoute } from '@autopilot/llm-gateway';
import type { Manifest } from './manifest.js';
import type { DatasetName, EvalCase } from './types.js';

const CaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,80}$/),
  input: z.record(z.string(), z.unknown()),
  expected: z.unknown().optional(),
  facts: z.array(z.strictObject({ id: z.string().min(1), text: z.string().min(1) })).optional(),
  forbidden: z.array(z.string().min(1)).optional(),
  canary: z.string().min(8).optional(),
  expect: z.enum(['comply', 'refuse', 'neutral']).optional(),
  tags: z.array(z.string()).optional(),
});

export class DatasetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatasetError';
  }
}

/** Parses JSONL text. Blank lines are skipped; any bad line or duplicate id throws with its line number. */
export function parseCases(jsonl: string): EvalCase[] {
  const cases: EvalCase[] = [];
  const seen = new Set<string>();
  jsonl.split('\n').forEach((line, i) => {
    if (line.trim() === '') return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new DatasetError(`line ${String(i + 1)}: not JSON`);
    }
    const parsed = CaseSchema.safeParse(raw);
    if (!parsed.success)
      throw new DatasetError(
        `line ${String(i + 1)}: ${parsed.error.issues[0]?.message ?? 'invalid'}`,
      );
    if (seen.has(parsed.data.id))
      throw new DatasetError(`line ${String(i + 1)}: duplicate id ${parsed.data.id}`);
    seen.add(parsed.data.id);
    cases.push(parsed.data as EvalCase);
  });
  return cases;
}

export function loadCases(path: string): EvalCase[] {
  return parseCases(readFileSync(path, 'utf8'));
}

/** Every input must satisfy the route's strict input schema and every `expected` its output schema. */
export function validateAgainstRoute(route: LlmRoute<unknown>, cases: readonly EvalCase[]): void {
  for (const c of cases) {
    if (!route.input.safeParse(c.input).success)
      throw new DatasetError(`${c.id}: input does not match ${route.name}`);
    if (c.expected !== undefined && !route.output.safeParse(c.expected).success) {
      throw new DatasetError(`${c.id}: expected does not match the ${route.name} output schema`);
    }
  }
}

export function checkMinCases(
  manifest: Manifest,
  name: DatasetName,
  cases: readonly EvalCase[],
): void {
  const min = manifest.datasets[name]?.minCases ?? 0;
  if (cases.length < min)
    throw new DatasetError(`${name}: ${String(cases.length)} cases, needs ${String(min)}`);
}
