import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RouteScore } from './score.js';

export interface RunSummary {
  runId: string;
  startedAt: string;
  finishedAt: string;
  mode: 'live' | 'replay';
  gitSha: string;
  routes: RouteScore[];
  costUsdMicros: number;
  pass: boolean;
}

export function summarize(
  meta: {
    runId: string;
    startedAt: string;
    finishedAt: string;
    mode: 'live' | 'replay';
    gitSha: string;
  },
  routes: RouteScore[],
): RunSummary {
  return {
    ...meta,
    routes,
    costUsdMicros: routes.reduce((a, r) => a + r.costUsdMicros, 0),
    pass: routes.every((r) => r.pass),
  };
}

/** Summaries hold scores and codes only. Throws if any given case or output string appears in the JSON. */
export function assertNoContent(summary: RunSummary, strings: readonly string[]): void {
  const json = JSON.stringify(summary);
  for (const s of strings)
    if (s.length >= 4 && json.includes(s)) throw new Error('run summary contains case content');
}

export function writeSummary(dir: string, summary: RunSummary): string {
  const day = summary.startedAt.slice(0, 10);
  const folder = join(dir, 'history', day);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${summary.runId}.json`);
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(dir, 'latest.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return file;
}
