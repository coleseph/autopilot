/**
 * Every scenario the fake API serves (T-908 section 2). A new screen adds a file to this folder that
 * exports a `*_SCENARIOS` array; nothing here changes, so two screens never conflict on one line.
 */
import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Scenario } from '../fake-api/types.js';

const NOT_FIXTURES = new Set(['index.ts', 'build.ts']);

/** The fixture files in this folder, sorted so the order never depends on the disk. */
export function fixtureFiles(dir = dirname(fileURLToPath(import.meta.url))): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !NOT_FIXTURES.has(f))
    .sort();
}

const modules: Record<string, unknown>[] = await Promise.all(
  fixtureFiles().map(
    (f) => import(`./${f.replace(/\.ts$/u, '.js')}`) as Promise<Record<string, unknown>>,
  ),
);

export const ALL_SCENARIOS: readonly Scenario[] = modules.flatMap((m) =>
  Object.entries(m)
    .filter(([name]) => name.endsWith('_SCENARIOS'))
    .flatMap(([, list]) => list as readonly Scenario[]),
);
