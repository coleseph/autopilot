/**
 * Rerun reporting (T-908 criterion 5, section 7). A mobile job that runs again (`run_attempt > 1`) writes
 * a warning annotation and a job-summary line, so a pass on rerun reads as a flake to fix, never as
 * a pass. Pure text builders here; the workflow prints them.
 */
export interface RerunInput {
  readonly job: string;
  readonly attempt: number;
  /** Failing test names of the earlier attempts, read from their JUnit artifacts by the workflow. */
  readonly earlierFailures?: readonly string[];
}

export function isRerun(attempt: number): boolean {
  return Number.isInteger(attempt) && attempt > 1;
}

export function rerunAnnotation(i: RerunInput): string | null {
  if (!isRerun(i.attempt)) return null;
  return `::warning title=Rerun of ${i.job}::attempt ${i.attempt}. A pass on rerun is a flake to fix, not a pass.`;
}

export function rerunSummary(i: RerunInput): string | null {
  if (!isRerun(i.attempt)) return null;
  const head = `Rerun of a mobile job (${i.job}): attempt ${i.attempt}. A pass on rerun is a flake to fix, not a pass.`;
  const failures = i.earlierFailures ?? [];
  if (failures.length === 0) return head;
  return [head, '', 'Failed in an earlier attempt:', ...failures.map((f) => `- ${f}`)].join('\n');
}

if (process.argv[1]?.endsWith('rerun-report.ts')) {
  const input: RerunInput = {
    job: process.env['JOB'] ?? 'mobile',
    attempt: Number(process.env['RUN_ATTEMPT'] ?? '1'),
    earlierFailures: (process.env['EARLIER_FAILURES'] ?? '').split('\n').filter((l) => l !== ''),
  };
  const note = rerunAnnotation(input);
  if (note) process.stdout.write(`${note}\n`);
  const summary = rerunSummary(input);
  if (summary) process.stderr.write(`${summary}\n`);
}
