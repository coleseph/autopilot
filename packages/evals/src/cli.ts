#!/usr/bin/env tsx
/**
 * `pnpm --filter @autopilot/evals evals [--route r] [--out dir]`.
 * Replay mode only here: live and record runs happen in the AWS eval task (design section 6), which
 * reuses runRoute with the same manifests. The mode check delegates to the gateway's resolveMode, so
 * CI can never run anything but replay.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createGateway,
  createMemoryLedger,
  createReplayTransport,
  extractRequirements,
  resolveMode,
  type LlmRoute,
} from '@autopilot/llm-gateway';
import { checkMinCases, loadCases, validateAgainstRoute } from './dataset.js';
import { summarize, writeSummary } from './history.js';
import { parseManifest } from './manifest.js';
import { buildGraders, runRoute } from './runner.js';
import type { DatasetName, EvalCase } from './types.js';

const ROOT = fileURLToPath(new URL('../../../fixtures/evals/', import.meta.url));
/** Routes the harness can run. Each route's owning item adds itself here with its datasets. */
const ROUTES: Record<string, LlmRoute<unknown>> = {
  extractRequirements: extractRequirements,
};

async function main(argv: string[]): Promise<number> {
  const mode = resolveMode(process.env);
  if (mode !== 'replay') {
    console.error('Live and record runs happen in the AWS eval task, not through this CLI.');
    return 2;
  }
  const pick = argv.includes('--route') ? argv[argv.indexOf('--route') + 1] : undefined;
  const out = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : undefined;
  const names = readdirSync(ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(ROOT, d.name, 'eval.json')))
    .map((d) => d.name)
    .filter((n) => pick === undefined || n === pick);
  const startedAt = new Date().toISOString();
  const results = [];
  for (const name of names) {
    const route = ROUTES[name];
    if (!route) throw new Error(`manifest for unknown route ${name}`);
    const manifest = parseManifest(JSON.parse(readFileSync(join(ROOT, name, 'eval.json'), 'utf8')));
    const datasets: Partial<Record<DatasetName, EvalCase[]>> = {};
    for (const [ds, spec] of Object.entries(manifest.datasets) as [
      DatasetName,
      { file: string },
    ][]) {
      const cases = loadCases(join(ROOT, name, spec.file));
      validateAgainstRoute(route, cases);
      checkMinCases(manifest, ds, cases);
      datasets[ds] = cases;
    }
    const gateway = createGateway({
      // Eval cases are synthetic and answered from recordings: no real user's data reaches a model
      // here, so there is no user whose consent could be missing (T-924).
      consent: { isGranted: () => Promise.resolve(true) },
      transport: createReplayTransport(join(ROOT, name, 'recordings')),
      ledger: createMemoryLedger(),
    });
    results.push(
      await runRoute({
        route,
        manifest,
        datasets,
        gateway,
        graders: buildGraders(manifest),
        samples: manifest.samples.replay,
        costCapUsd: manifest.costCapUsd.live,
      }),
    );
  }
  const summary = summarize(
    {
      runId: randomUUID(),
      startedAt,
      finishedAt: new Date().toISOString(),
      mode: 'replay',
      gitSha: process.env['GITHUB_SHA'] ?? 'local',
    },
    results,
  );
  for (const r of summary.routes) {
    console.log(
      `${r.pass ? 'PASS' : 'FAIL'} ${r.route} quality=${r.quality.toFixed(3)}${r.void ? ` void=${r.void}` : ''}`,
    );
    for (const g of r.graders.filter((x) => !x.pass))
      console.log(`  ${g.id}: ${g.score.toFixed(3)} < ${String(g.min)} ${JSON.stringify(g.codes)}`);
  }
  if (out) writeSummary(out, summary);
  return summary.pass ? 0 : 1;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
