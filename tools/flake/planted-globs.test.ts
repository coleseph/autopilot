/**
 * T-814 (watchdog condition for part 2): the planted order-dependent pair fails under some orders
 * on purpose, so no glob that picks what runs or what is measured may match it. This reads the
 * globs themselves, so a later glob change that would pull it in fails here first.
 */
import { globSync, readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import config from '../../vitest.config.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PLANTED = 'fixtures/flake/order-dependent.planted.ts';

interface ProjectConfig {
  readonly test?: { readonly name?: string; readonly include?: readonly string[] };
}

const matchesAny = (path: string, globs: readonly string[]) =>
  globs.some((g) => !g.startsWith('!') && matchesGlob(path, g));

describe('the planted order-dependent pair is outside every suite glob (T-814)', () => {
  const projects = (config.test?.projects ?? []) as readonly ProjectConfig[];

  it('no vitest project includes it, while each still includes its own tests', () => {
    expect(projects.length).toBeGreaterThanOrEqual(5);
    for (const p of projects) {
      const include = p.test?.include ?? [];
      expect(include.length, `project ${p.test?.name ?? '?'} has include globs`).toBeGreaterThan(0);
      expect(matchesAny(PLANTED, include), `project ${p.test?.name ?? '?'}`).toBe(false);
    }
    // Control: the same check does see the reporter's own test in the unit project.
    const unit = projects.find((p) => p.test?.name === 'unit');
    expect(matchesAny('tools/flake/report.test.ts', unit?.test?.include ?? [])).toBe(true);
  });

  it('coverage does not measure it', () => {
    const include = config.test?.coverage?.include ?? [];
    expect(include.length).toBeGreaterThan(0);
    expect(matchesAny(PLANTED, include)).toBe(false);
  });

  it('no Stryker config mutates or runs it', () => {
    const files = globSync('**/stryker*.{json,conf.json,config.json}', {
      cwd: ROOT,
      exclude: (f) => f.includes('node_modules'),
    });
    for (const f of files) {
      const conf = JSON.parse(readFileSync(`${ROOT}/${f}`, 'utf8')) as {
        mutate?: string[];
        testFiles?: string[];
      };
      expect(matchesAny(PLANTED, conf.mutate ?? []), `${f} mutate`).toBe(false);
      expect(matchesAny(PLANTED, conf.testFiles ?? []), `${f} testFiles`).toBe(false);
    }
  });
});
