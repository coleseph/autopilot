import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { findFlakes, issueBody, wrapRun, type Run, type VitestJson } from './report.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./report.ts', import.meta.url));
const PLANTED_CONFIG = join(ROOT, 'fixtures/flake/vitest.config.ts');
const PLANTED = 'fixtures/flake/order-dependent.planted.ts';
const dir = mkdtempSync(join(tmpdir(), 'flake-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The child vitest must not see the parent's VITEST_* variables, or it acts as a worker of it. */
const CHILD_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITEST'))),
  CI: 'true',
};

function report(file: string, tests: Record<string, string>): VitestJson {
  return {
    testResults: [
      {
        name: join(ROOT, file),
        assertionResults: Object.entries(tests).map(([fullName, status]) => ({ fullName, status })),
      },
    ],
  };
}

describe('flake reporter', () => {
  it('sorts a test that fails under some seeds as flaky and one that always fails as failing', () => {
    const runs: Run[] = [
      {
        seed: 1,
        report: report('a.test.ts', { steady: 'passed', order: 'failed', broken: 'failed' }),
      },
      {
        seed: 2,
        report: report('a.test.ts', { steady: 'passed', order: 'passed', broken: 'failed' }),
      },
      {
        seed: 3,
        report: report('a.test.ts', { steady: 'passed', order: 'failed', broken: 'failed' }),
      },
    ];
    const r = findFlakes(runs, ROOT);
    expect(r.flaky).toEqual([
      { file: 'a.test.ts', test: 'order', failedSeeds: [1, 3], passedSeeds: [2] },
    ]);
    expect(r.failing).toEqual([
      { file: 'a.test.ts', test: 'broken', failedSeeds: [1, 2, 3], passedSeeds: [] },
    ]);
  });

  it('ignores skipped and todo tests, and reports nothing when every run passed', () => {
    const r = findFlakes(
      [
        { seed: 1, report: report('a.test.ts', { ok: 'passed', later: 'skipped', idea: 'todo' }) },
        { seed: 2, report: report('a.test.ts', { ok: 'passed', later: 'pending' }) },
      ],
      ROOT,
    );
    expect(r).toEqual({ runs: 2, flaky: [], failing: [] });
    expect(issueBody(r)).toContain('Every test passed in every run.');
  });

  it('writes an issue body with the seeds that replay it, and escapes table syntax', () => {
    const body = issueBody({
      runs: 3,
      flaky: [{ file: 'a.test.ts', test: 'x | y', failedSeeds: [1, 3], passedSeeds: [2] }],
      failing: [],
    });
    expect(body).toContain('| `a.test.ts` | x \\| y | 1, 3 | 2 |');
    expect(body).toContain('--sequence.seed=<seed>');
    expect(body).not.toContain('Failing in every run');
  });

  it('names the planted order-dependent test from real shuffled runs, and only it (T-814 AC 4)', () => {
    // Run the planted file under shuffled seeds until it has both passed and failed at least
    // once. vitest's shuffle is deterministic per seed, so this is bounded and repeatable.
    const runs: Run[] = [];
    const outcomes = new Set<string>();
    for (let seed = 1; seed <= 20 && outcomes.size < 2; seed += 1) {
      const out = join(dir, `run-${seed}.json`);
      spawnSync(
        process.execPath,
        [
          join(ROOT, 'node_modules/vitest/vitest.mjs'),
          'run',
          '--config',
          PLANTED_CONFIG,
          '--sequence.shuffle',
          `--sequence.seed=${seed}`,
          '--reporter=json',
          `--outputFile=${out}`,
        ],
        { cwd: ROOT, encoding: 'utf8', env: CHILD_ENV },
      );
      const run: Run = { seed, report: JSON.parse(readFileSync(out, 'utf8')) as VitestJson };
      writeFileSync(out, JSON.stringify(run));
      runs.push(run);
      for (const f of run.report.testResults)
        for (const t of f.assertionResults)
          if (t.fullName.endsWith('reads the shared list')) outcomes.add(t.status);
    }
    expect(outcomes).toEqual(new Set(['passed', 'failed']));

    const r = findFlakes(runs, ROOT);
    expect(r.failing).toEqual([]);
    expect(r.flaky.map((f) => `${f.file} > ${f.test}`)).toEqual([
      `${PLANTED} > planted order dependence reads the shared list`,
    ]);

    // The CLI writes the issue body naming it, and fails the job.
    const md = join(dir, 'issue.md');
    const cli = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        SCRIPT,
        md,
        ...runs.map((x) => join(dir, `run-${x.seed}.json`)),
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    expect(cli.status).toBe(1);
    expect(cli.stdout).toContain(
      `flake: ${PLANTED} > planted order dependence reads the shared list`,
    );
    expect(readFileSync(md, 'utf8')).toContain('planted order dependence reads the shared list');
  }, 120_000);

  it('no suite of the repository runs the planted file: unit, infra, integration, system, e2e or app-client', () => {
    // The planted pair fails under some orders on purpose. If a normal glob picked it up, the real
    // suite would turn flaky, so every project's file list is checked (coverage reads only
    // apps/*/src and packages/*/src, and the repository has no mutation config).
    const listed = execFileSync(
      process.execPath,
      [join(ROOT, 'node_modules/vitest/vitest.mjs'), 'list', '--filesOnly'],
      { cwd: ROOT, encoding: 'utf8', env: CHILD_ENV },
    );
    const projects = new Set([...listed.matchAll(/^\[([a-z0-9-]+)\] /gm)].map((m) => m[1]));
    expect(projects).toEqual(
      new Set(['unit', 'app-client', 'infra', 'e2e', 'system', 'integration']),
    );
    expect(listed).toContain('tools/flake/report.test.ts');
    expect(listed).not.toContain('planted');
  }, 60_000);

  it('wraps a vitest report with its seed, and refuses a run that left no report', () => {
    const raw = JSON.stringify(report('a.test.ts', { ok: 'passed' }));
    expect(wrapRun(42, raw).seed).toBe(42);
    expect(() => wrapRun(42, undefined)).toThrow(/did not finish/);
    expect(() => wrapRun(42, '{}')).toThrow(/not a vitest JSON report/);
    const input = join(dir, 'raw.json');
    const output = join(dir, 'wrapped.json');
    writeFileSync(input, raw);
    execFileSync(
      process.execPath,
      ['--experimental-strip-types', SCRIPT, '--wrap', '7', input, output],
      {
        cwd: ROOT,
      },
    );
    expect((JSON.parse(readFileSync(output, 'utf8')) as Run).seed).toBe(7);
  });

  it('the CLI exits 0 for runs where everything passed, and 2 with no runs', () => {
    const run = join(dir, 'clean.json');
    writeFileSync(run, JSON.stringify({ seed: 7, report: report('a.test.ts', { ok: 'passed' }) }));
    const md = join(dir, 'clean.md');
    execFileSync(process.execPath, ['--experimental-strip-types', SCRIPT, md, run], { cwd: ROOT });
    expect(readFileSync(md, 'utf8')).toContain('Every test passed in every run.');
    const none = spawnSync(process.execPath, ['--experimental-strip-types', SCRIPT, md], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(none.status).toBe(2);
    // A raw vitest report (not wrapped with its seed) is refused, not read as a clean run.
    const raw = join(dir, 'raw-report.json');
    writeFileSync(raw, JSON.stringify(report('a.test.ts', { ok: 'passed' })));
    const refused = spawnSync(process.execPath, ['--experimental-strip-types', SCRIPT, md, raw], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('is not a run file');
  });

  it('a night with fewer runs than planned exits 2, never 0, even when every run left passed', () => {
    // A shuffled job that crashed or timed out uploads no run file. The rest may all pass, and
    // reading them as a clean night would close an open flaky-test issue.
    const runs = [1, 2, 3, 4, 5].map((n) => {
      const f = join(dir, `short-${String(n)}.json`);
      writeFileSync(f, JSON.stringify({ seed: n, report: report('a.test.ts', { ok: 'passed' }) }));
      return f;
    });
    const md = join(dir, 'short.md');
    const cli = (files: readonly string[]) =>
      spawnSync(
        process.execPath,
        ['--experimental-strip-types', SCRIPT, '--expect', '6', md, ...files],
        { cwd: ROOT, encoding: 'utf8' },
      );
    const short = cli(runs);
    expect(short.status).toBe(2);
    expect(short.stderr).toContain('only 5 of 6 shuffled runs left a report');
    const six = join(dir, 'short-6.json');
    writeFileSync(six, JSON.stringify({ seed: 6, report: report('a.test.ts', { ok: 'passed' }) }));
    expect(cli([...runs, six]).status).toBe(0);
  });
});
