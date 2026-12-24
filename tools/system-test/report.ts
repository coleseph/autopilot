/**
 * T-728 D11: turns one system-test run's output into CI artifacts, without touching the journey.
 *
 * The journey prints `[system] <step>: <ms> ms` per step (wait.ts timings), and with
 * SYSTEM_TEST_VERBOSE=1 the stack prints every process line as `[<name>]   <line>`. From the
 * captured output this writes:
 *
 * - `timings.json`: the steps, the run's wall time and the budget (the nightly trend source);
 * - `logs/<process>.log`: one file per process, uploaded only when the run fails;
 * - a Markdown table appended to $GITHUB_STEP_SUMMARY when that is set.
 *
 * It exits 1 when the run took longer than the budget (AC 4: under 10 minutes), so the budget is
 * asserted even when every test passed; when no test passed or any was skipped (for example
 * DATABASE_URL unset), so a skipped journey cannot pass the job; and when the core journey ran in
 * this shard but printed no step timing. A T-810 shard may hold no core journey at all.
 *
 *   node --experimental-strip-types tools/system-test/report.ts <run.log> <out-dir> <elapsed-ms>
 *
 * T-810: `report.ts --check-shards <timings-dir>` then runs once over every shard's timings.json
 * and fails unless each journey file on disk ran in exactly one shard and the core journey printed
 * its step timings (see checkShards).
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BUDGET_MS = 10 * 60_000;

export interface StepTiming {
  readonly step: string;
  readonly ms: number;
}

export interface RunReport {
  readonly steps: readonly StepTiming[];
  /** From vitest's summary line: tests that passed and that were skipped in this run (shard). */
  readonly tests: { readonly passed: number; readonly skipped: number };
  /** The core journey's file ran here; only it prints step timings. */
  readonly coreJourney: boolean;
  /** T-810: the journey files vitest reported in this shard (repo-relative, sorted). */
  readonly files: readonly string[];
  readonly elapsedMs: number;
  readonly budgetMs: number;
  readonly withinBudget: boolean;
}

const TIMING = /^\[system\] (.+): (\d+) ms$/;
export const CORE_JOURNEY = 'tools/system-test/journey.system.test.ts';
// vitest's per-file result line: ` ✓ |system| tools/system-test/x.system.test.ts (6 tests) 54383ms`.
// With colour on (CI), the project is a badge instead: ` ✓  system  tools/...` once ANSI is gone.
const FILE_LINE =
  /^[✓×❯↓]\s+(?:(?:\|system\||system)\s+)?(tools\/system-test\/[a-z0-9-]+\.system\.test\.ts)\b/;
// The stack pads `[name]` to 10 columns; a long name is followed by no space at all.
const PROCESS_LINE = /^\[([a-z][a-z0-9-]{0,30})\]\s*(.*)$/;
const NOT_PROCESSES = new Set(['system', 'egress-guard']);

/** Strips ANSI colour codes (vitest colours its reporter output). */
function plain(line: string): string {
  // eslint-disable-next-line no-control-regex
  return line.replace(/\u001b\[[0-9;]*m/g, '');
}

export function parseTimings(text: string): StepTiming[] {
  const out: StepTiming[] = [];
  for (const raw of text.split('\n')) {
    const m = TIMING.exec(plain(raw).trimEnd());
    if (m?.[1] !== undefined && m[2] !== undefined) out.push({ step: m[1], ms: Number(m[2]) });
  }
  return out;
}

/** Process lines by process name, in order. Lines from the harness itself are left out. */
export function splitProcessLogs(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const raw of text.split('\n')) {
    const m = PROCESS_LINE.exec(plain(raw).trimEnd());
    const name = m?.[1];
    if (name === undefined || NOT_PROCESSES.has(name)) continue;
    let list = out.get(name);
    if (list === undefined) out.set(name, (list = []));
    list.push(m?.[2] ?? '');
  }
  return out;
}

/** Passed and skipped counts from vitest's `Tests  … (n)` summary line; zero when it is missing. */
export function parseTestCounts(text: string): { passed: number; skipped: number } {
  for (const raw of text.split('\n')) {
    const line = plain(raw).trim();
    if (!/^Tests\s/.test(line)) continue;
    const count = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(line)?.[1] ?? 0);
    return { passed: count('passed'), skipped: count('skipped') };
  }
  return { passed: 0, skipped: 0 };
}

/** The journey files vitest reported a result for, from its per-file lines. */
export function parseFiles(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.split('\n')) {
    const m = FILE_LINE.exec(plain(raw).trim());
    if (m?.[1] !== undefined) out.add(m[1]);
  }
  return [...out].sort();
}

export function buildReport(text: string, elapsedMs: number, budgetMs = BUDGET_MS): RunReport {
  return {
    steps: parseTimings(text),
    tests: parseTestCounts(text),
    coreJourney: text.includes(CORE_JOURNEY),
    files: parseFiles(text),
    elapsedMs,
    budgetMs,
    withinBudget: elapsedMs <= budgetMs,
  };
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** Step names come from the journey source, but escape table syntax anyway. */
function cell(text: string): string {
  return text.replace(/[|\\`<>]/g, (c) => `\\${c}`);
}

export function summaryMarkdown(r: RunReport): string {
  const lines = [
    '### System test (T-728)',
    '',
    `Run took **${seconds(r.elapsedMs)}** of a ${seconds(r.budgetMs)} budget: ${
      r.withinBudget ? 'within budget' : '**over budget**'
    }.`,
    '',
  ];
  lines.push(`Tests: ${String(r.tests.passed)} passed, ${String(r.tests.skipped)} skipped.`, '');
  if (r.steps.length === 0) {
    lines.push(
      r.coreJourney
        ? 'No step timings were printed (the journey did not reach its afterAll).'
        : 'The core journey ran in another shard; no step timings here.',
      '',
    );
    return lines.join('\n');
  }
  lines.push('| Step | Time |', '| --- | ---: |');
  for (const s of r.steps) lines.push(`| ${cell(s.step)} | ${seconds(s.ms)} |`);
  lines.push('');
  return lines.join('\n');
}

/** Writes timings.json and logs/<process>.log under outDir; returns the report. */
export function writeArtifacts(text: string, outDir: string, elapsedMs: number): RunReport {
  const report = buildReport(text, elapsedMs);
  mkdirSync(join(outDir, 'logs'), { recursive: true });
  writeFileSync(join(outDir, 'timings.json'), `${JSON.stringify(report, null, 2)}\n`);
  for (const [name, lines] of splitProcessLogs(text))
    writeFileSync(join(outDir, 'logs', `${name}.log`), `${lines.join('\n')}\n`);
  return report;
}

/**
 * T-810 AC 2: across every shard's report, each journey file on disk ran exactly once and the core
 * journey ran with its step timings. A shard's own check passes on any non-empty set of files, so
 * without this a file vitest left out (a rename, a shard that ran nothing) would go unseen.
 * Returns the problems; none means the gate may pass.
 */
export function checkShards(
  reports: readonly Pick<RunReport, 'files' | 'steps' | 'coreJourney'>[],
  journeyFiles: readonly string[],
): string[] {
  const problems: string[] = [];
  if (reports.length === 0) problems.push('no shard report found');
  const seen = new Map<string, number>();
  for (const r of reports) for (const f of r.files) seen.set(f, (seen.get(f) ?? 0) + 1);
  for (const f of journeyFiles) {
    const n = seen.get(f) ?? 0;
    if (n === 0) problems.push(`${f} ran in no shard`);
    if (n > 1) problems.push(`${f} ran in ${String(n)} shards`);
  }
  for (const f of seen.keys())
    if (!journeyFiles.includes(f)) problems.push(`${f} is not a journey file on disk`);
  if (!journeyFiles.includes(CORE_JOURNEY)) problems.push(`${CORE_JOURNEY} is missing`);
  if (!reports.some((r) => r.coreJourney && r.steps.length > 0))
    problems.push('the core journey printed no step timings in any shard');
  return problems;
}

/** Every `*.system.test.ts` under tools/system-test, repo-relative and sorted. */
export function journeyFilesIn(repoRoot: string): string[] {
  const dir = join(repoRoot, 'tools', 'system-test');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.system.test.ts'))
    .map((f) => relative(repoRoot, join(dir, f)).split('\\').join('/'))
    .sort();
}

/** Every timings.json below `dir` (one per downloaded shard artifact). */
function readShardReports(dir: string): RunReport[] {
  const out: RunReport[] = [];
  for (const entry of readdirSync(dir, { recursive: true, encoding: 'utf8' }))
    if (entry.endsWith('timings.json'))
      out.push(JSON.parse(readFileSync(join(dir, entry), 'utf8')) as RunReport);
  return out;
}

function checkShardsMain(argv: readonly string[]): number {
  const [dir, repoRoot = '.'] = argv;
  if (dir === undefined) {
    process.stderr.write('usage: report.ts --check-shards <timings-dir> [repo-root]\n');
    return 2;
  }
  const reports = readShardReports(dir);
  const problems = checkShards(reports, journeyFilesIn(repoRoot));
  for (const p of problems) process.stderr.write(`${p}\n`);
  if (problems.length === 0)
    process.stdout.write(`every journey file ran once across ${String(reports.length)} shards\n`);
  return problems.length === 0 ? 0 : 1;
}

function main(argv: readonly string[]): number {
  if (argv[0] === '--check-shards') return checkShardsMain(argv.slice(1));
  const [logPath, outDir, elapsed] = argv;
  const elapsedMs = Number(elapsed);
  if (logPath === undefined || outDir === undefined || !Number.isFinite(elapsedMs)) {
    process.stderr.write('usage: report.ts <run.log> <out-dir> <elapsed-ms>\n');
    return 2;
  }
  const report = writeArtifacts(readFileSync(logPath, 'utf8'), outDir, elapsedMs);
  const md = summaryMarkdown(report);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined && summary !== '') appendFileSync(summary, md);
  process.stdout.write(md);
  // A shard holds some journey files; each must have run (none skipped), and the core journey,
  // where it ran, must have printed its step timings.
  if (report.tests.passed === 0 || report.tests.skipped > 0) {
    process.stderr.write(
      `journeys skipped or none passed (passed ${String(report.tests.passed)}, skipped ${String(report.tests.skipped)})\n`,
    );
    return 1;
  }
  if (report.coreJourney && report.steps.length === 0) {
    process.stderr.write('no journey step ran: the system test was skipped or failed in setup\n');
    return 1;
  }
  if (!report.withinBudget) {
    process.stderr.write(
      `system test took ${seconds(elapsedMs)}, over the ${seconds(report.budgetMs)} budget\n`,
    );
    return 1;
  }
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href)
  process.exitCode = main(process.argv.slice(2));
