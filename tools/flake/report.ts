/**
 * T-814 AC 4: names the tests that are order dependent across shuffled runs.
 *
 * The nightly flake job runs a suite several times with `--sequence.shuffle` and a different
 * seed each time, writing vitest's JSON report per run. This reads those reports and sorts every
 * test into one of two groups:
 * - flaky: it failed in some runs and passed in others, so its result depends on order (or on
 *   time, which T-814 part 1 removed from unit tests).
 * - failing: it failed in every run, so it is broken whatever the order.
 * It writes the issue body naming each one with the seeds it failed under, and exits 1 if either
 * group has any test.
 *
 *   node --experimental-strip-types tools/flake/report.ts <out.md> <run.json>...
 *   node --experimental-strip-types tools/flake/report.ts --wrap <seed> <vitest.json> <run.json>
 *
 * Each run file is `{ seed, report }`, where report is vitest's `--reporter=json` output. That
 * keeps the seed beside the result, so the issue says how to replay the failing order.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { argv, cwd, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

export interface VitestJson {
  readonly testResults: readonly {
    readonly name: string;
    readonly assertionResults: readonly {
      readonly fullName: string;
      readonly status: string;
    }[];
  }[];
}

export interface Run {
  readonly seed: number;
  readonly report: VitestJson;
}

export interface Finding {
  readonly file: string;
  readonly test: string;
  readonly failedSeeds: readonly number[];
  readonly passedSeeds: readonly number[];
}

export interface FlakeReport {
  readonly runs: number;
  readonly flaky: readonly Finding[];
  readonly failing: readonly Finding[];
}

/** Every test that did not pass in every run where it ran. Skipped and todo tests are ignored. */
export function findFlakes(runs: readonly Run[], root = cwd()): FlakeReport {
  const seen = new Map<
    string,
    { file: string; test: string; failed: number[]; passed: number[] }
  >();
  for (const run of runs) {
    for (const file of run.report.testResults) {
      const rel = relative(root, file.name) || file.name;
      for (const t of file.assertionResults) {
        if (t.status !== 'passed' && t.status !== 'failed') continue;
        const key = `${rel}\u0000${t.fullName}`;
        const entry = seen.get(key) ?? { file: rel, test: t.fullName, failed: [], passed: [] };
        (t.status === 'passed' ? entry.passed : entry.failed).push(run.seed);
        seen.set(key, entry);
      }
    }
  }
  const flaky: Finding[] = [];
  const failing: Finding[] = [];
  for (const e of [...seen.values()].sort((a, b) =>
    a.file === b.file ? a.test.localeCompare(b.test) : a.file.localeCompare(b.file),
  )) {
    if (e.failed.length === 0) continue;
    const finding = { file: e.file, test: e.test, failedSeeds: e.failed, passedSeeds: e.passed };
    (e.passed.length > 0 ? flaky : failing).push(finding);
  }
  return { runs: runs.length, flaky, failing };
}

/** Escapes text for a markdown table cell. */
function cell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

/** The issue body: one table row per finding, with the seed that replays the failure. */
export function issueBody(report: FlakeReport): string {
  const lines = [`Shuffled runs: ${report.runs}.`, ''];
  const table = (title: string, findings: readonly Finding[]) => {
    if (findings.length === 0) return;
    lines.push(`### ${title}`, '', '| File | Test | Failed with seeds | Passed with seeds |');
    lines.push('| --- | --- | --- | --- |');
    for (const f of findings)
      lines.push(
        `| \`${cell(f.file)}\` | ${cell(f.test)} | ${f.failedSeeds.join(', ')} | ${f.passedSeeds.join(', ') || 'none'} |`,
      );
    lines.push('');
  };
  table('Order dependent (failed in some runs, passed in others)', report.flaky);
  table('Failing in every run', report.failing);
  if (report.flaky.length === 0 && report.failing.length === 0)
    lines.push('Every test passed in every run.');
  else
    lines.push(
      'Replay one order with `npx vitest run <file> --sequence.shuffle --sequence.seed=<seed>`.',
    );
  return lines.join('\n') + '\n';
}

/** Pairs one vitest JSON report with the seed it ran under. A missing report is a run that died. */
export function wrapRun(seed: number, reportText: string | undefined): Run {
  if (reportText === undefined) throw new Error('no vitest report: the run did not finish');
  const report = JSON.parse(reportText) as VitestJson;
  if (!Array.isArray(report.testResults)) throw new Error('not a vitest JSON report');
  return { seed, report };
}

function main(args: readonly string[]): number {
  if (args[0] === '--wrap') {
    const [, seedText, input, output] = args;
    const seed = Number(seedText);
    if (!Number.isSafeInteger(seed) || input === undefined || output === undefined) {
      console.error('usage: report.ts --wrap <seed> <vitest.json> <run.json>');
      return 2;
    }
    let text: string | undefined;
    try {
      text = readFileSync(input, 'utf8');
    } catch {
      text = undefined;
    }
    writeFileSync(output, JSON.stringify(wrapRun(seed, text)));
    return 0;
  }
  // --expect <n>: the number of runs the night planned. Fewer files means a run died before it
  // wrote its report, and the passing rest must not read as a clean night (it would close the issue).
  let expected: number | undefined;
  let rest = args;
  if (args[0] === '--expect') {
    expected = Number(args[1]);
    rest = args.slice(2);
    if (!Number.isSafeInteger(expected) || expected < 1) {
      console.error('usage: report.ts [--expect <n>] <out.md> <run.json>...');
      return 2;
    }
  }
  const [out, ...files] = rest;
  if (out === undefined || files.length === 0) {
    console.error('usage: report.ts [--expect <n>] <out.md> <run.json>...');
    return 2;
  }
  if (expected !== undefined && files.length !== expected) {
    const msg = `only ${String(files.length)} of ${String(expected)} shuffled runs left a report: a run died, so this night proves nothing`;
    writeFileSync(out, `${msg}\n`);
    console.error(msg);
    return 2;
  }
  const runs = files.map((f) => {
    const run = JSON.parse(readFileSync(f, 'utf8')) as Partial<Run>;
    if (typeof run.seed !== 'number' || !Array.isArray(run.report?.testResults))
      throw new Error(`${f} is not a run file: wrap vitest's report with --wrap first`);
    return run as Run;
  });
  const report = findFlakes(runs);
  writeFileSync(out, issueBody(report));
  for (const f of [...report.flaky, ...report.failing])
    console.log(`flake: ${f.file} > ${f.test} failed with seeds ${f.failedSeeds.join(', ')}`);
  return report.flaky.length + report.failing.length > 0 ? 1 : 0;
}

if (argv[1] !== undefined && fileURLToPath(import.meta.url) === argv[1]) exit(main(argv.slice(2)));
