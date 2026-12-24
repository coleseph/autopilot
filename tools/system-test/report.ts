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
 * asserted even when every test passed, and when no step printed a timing, so a journey that was
 * skipped (for example DATABASE_URL unset) cannot pass the job.
 *
 *   node --experimental-strip-types tools/system-test/report.ts <run.log> <out-dir> <elapsed-ms>
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BUDGET_MS = 10 * 60_000;

export interface StepTiming {
  readonly step: string;
  readonly ms: number;
}

export interface RunReport {
  readonly steps: readonly StepTiming[];
  readonly elapsedMs: number;
  readonly budgetMs: number;
  readonly withinBudget: boolean;
}

const TIMING = /^\[system\] (.+): (\d+) ms$/;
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

export function buildReport(text: string, elapsedMs: number, budgetMs = BUDGET_MS): RunReport {
  return {
    steps: parseTimings(text),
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
  if (r.steps.length === 0) {
    lines.push('No step timings were printed (the journey did not reach its afterAll).', '');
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

function main(argv: readonly string[]): number {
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
  if (report.steps.length === 0) {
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
