/**
 * T-815 D3/§5: which of the OLD release's tests run against the new schema. The list is read from
 * the old checkout (its own tests say what old code needs) and falls back to this tree's copy for
 * a target older than T-815.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

export const SuiteSchema = z.object({
  include: z.array(z.string().min(1)).min(1),
  exclude: z.array(z.object({ path: z.string().min(1), reason: z.string().min(10) })),
});
export type Suite = z.infer<typeof SuiteSchema>;

export const SUITE_FILE = 'tools/deploy/compat-suite.json';

export function readSuite(root: string): Suite | undefined {
  const path = join(root, SUITE_FILE);
  return existsSync(path) ? SuiteSchema.parse(JSON.parse(readFileSync(path, 'utf8'))) : undefined;
}

export function trackedFiles(root: string, globs: readonly string[]): string[] {
  const out = execFileSync(
    'git',
    ['-C', root, 'ls-files', '--', ...globs.map((g) => `:(glob)${g}`)],
    { encoding: 'utf8' },
  );
  return out
    .split('\n')
    .filter((l) => l !== '')
    .sort();
}

/** The files to run in `root` (an old checkout), minus the exclusions of whichever list applies. */
export function suiteFiles(root: string, fallbackRoot: string): string[] {
  const suite = readSuite(root) ?? readSuite(fallbackRoot);
  if (suite === undefined) throw new Error(`no ${SUITE_FILE} in ${root} or ${fallbackRoot}`);
  const skip = new Set(suite.exclude.map((e) => e.path));
  return trackedFiles(root, suite.include).filter((f) => !skip.has(f));
}
