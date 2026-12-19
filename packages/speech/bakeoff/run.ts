/**
 * Bake-off runner (design section 9). Runs every fixture through one SpeechToText adapter and
 * reports WER, filler recall and batch turnaround against the Transcribe thresholds. The audio
 * for each fixture comes from `audioFor` (live runs: Polly output uploaded to a test bucket);
 * nothing here touches user data. Tests run it against the fake adapter.
 */
import type { AudioFormat, SpeechToText } from '../src/port.js';
import { newJobId } from '../src/port.js';
import { countSpokenFillers, fillerRecall, percentile, wordErrorRate } from './metrics.js';
import { FIXTURES, type Fixture, type FixtureKind } from './fixtures.js';

export const THRESHOLDS = {
  werFluent: 0.12,
  werOverall: 0.18,
  fillerRecall: 0.7,
  turnaroundP90Seconds: 45,
} as const;

export interface BakeoffTarget {
  readonly adapter: SpeechToText;
  /** The audio object for a fixture, already uploaded, in the shape the adapter reads. */
  readonly audioFor: (f: Fixture) => Promise<{ bucket: string; key: string; format: AudioFormat }>;
  readonly now?: () => number;
  /** Sleep between polls (live runs wait; tests do not). */
  readonly wait?: () => Promise<void>;
  readonly maxPolls?: number;
  readonly fixtures?: readonly Fixture[];
}

export interface FixtureResult {
  readonly id: string;
  readonly kind: FixtureKind;
  readonly wer: number | null;
  readonly fillersScripted: number;
  readonly fillersFound: number;
  readonly turnaroundSeconds: number | null;
  readonly failed: boolean;
}

export interface BakeoffReport {
  readonly provider: string;
  readonly results: readonly FixtureResult[];
  readonly werFluent: number;
  readonly werOverall: number;
  readonly fillerRecall: number;
  readonly turnaroundP50Seconds: number;
  readonly turnaroundP90Seconds: number;
  readonly checks: Readonly<Record<keyof typeof THRESHOLDS, boolean>>;
  readonly passed: boolean;
}

const mean = (xs: readonly number[]): number =>
  xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;

async function runOne(t: BakeoffTarget, f: Fixture): Promise<FixtureResult> {
  const now = t.now ?? Date.now;
  const { format, ...object } = await t.audioFor(f);
  const jobId = newJobId();
  const started = now();
  const base = { id: f.id, kind: f.kind, fillersScripted: f.scriptedFillers };
  try {
    await t.adapter.start({ jobId, object, format });
    let result: Awaited<ReturnType<SpeechToText['poll']>> = 'running';
    for (let i = 0; i < (t.maxPolls ?? 120) && result === 'running'; i += 1) {
      result = await t.adapter.poll(jobId);
      if (result === 'running') await t.wait?.();
    }
    const seconds = (now() - started) / 1000;
    if (result === 'running' || 'failed' in result) {
      return { ...base, wer: null, fillersFound: 0, turnaroundSeconds: null, failed: true };
    }
    return {
      ...base,
      wer: wordErrorRate(f.script, result.text),
      fillersFound: countSpokenFillers(result.text),
      turnaroundSeconds: seconds,
      failed: false,
    };
  } finally {
    await t.adapter.cleanup(jobId);
  }
}

export async function runBakeoff(t: BakeoffTarget): Promise<BakeoffReport> {
  const results: FixtureResult[] = [];
  for (const f of t.fixtures ?? FIXTURES) results.push(await runOne(t, f));
  // A failed fixture counts as a total miss, so a flaky provider cannot pass.
  const wer = (r: FixtureResult) => r.wer ?? 1;
  const fluent = results.filter((r) => r.kind === 'fluent').map(wer);
  const filler = results.filter((r) => r.fillersScripted > 0);
  const times = results.flatMap((r) => (r.turnaroundSeconds === null ? [] : [r.turnaroundSeconds]));
  const report = {
    provider: t.adapter.provider,
    results,
    werFluent: mean(fluent),
    werOverall: mean(results.map(wer)),
    fillerRecall: mean(filler.map((r) => fillerRecall(r.fillersScripted, r.fillersFound))),
    turnaroundP50Seconds: percentile(times, 50),
    turnaroundP90Seconds: results.some((r) => r.failed) ? Infinity : percentile(times, 90),
  };
  const checks = {
    werFluent: report.werFluent <= THRESHOLDS.werFluent,
    werOverall: report.werOverall <= THRESHOLDS.werOverall,
    fillerRecall: report.fillerRecall >= THRESHOLDS.fillerRecall,
    turnaroundP90Seconds: report.turnaroundP90Seconds <= THRESHOLDS.turnaroundP90Seconds,
  };
  return { ...report, checks, passed: Object.values(checks).every(Boolean) };
}

/** The markdown table written to docs/design/T-602-bakeoff.md. */
export function formatReport(r: BakeoffReport): string {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const row = (name: string, got: string, limit: string, ok: boolean) =>
    `| ${name} | ${got} | ${limit} | ${ok ? 'pass' : 'FAIL'} |`;
  return [
    `# T-602 speech to text bake-off: ${r.provider}`,
    '',
    '| Measure | Result | Threshold | |',
    '| --- | --- | --- | --- |',
    row(
      'WER, fluent fixtures',
      pct(r.werFluent),
      `≤ ${pct(THRESHOLDS.werFluent)}`,
      r.checks.werFluent,
    ),
    row(
      'WER, all fixtures',
      pct(r.werOverall),
      `≤ ${pct(THRESHOLDS.werOverall)}`,
      r.checks.werOverall,
    ),
    row(
      'Filler recall',
      pct(r.fillerRecall),
      `≥ ${pct(THRESHOLDS.fillerRecall)}`,
      r.checks.fillerRecall,
    ),
    row(
      'Turnaround p90',
      Number.isFinite(r.turnaroundP90Seconds)
        ? `${r.turnaroundP90Seconds.toFixed(1)} s`
        : 'a job failed',
      `≤ ${String(THRESHOLDS.turnaroundP90Seconds)} s`,
      r.checks.turnaroundP90Seconds,
    ),
    '',
    `Turnaround p50: ${r.turnaroundP50Seconds.toFixed(1)} s. Fixtures: ${String(r.results.length)}, failed: ${String(r.results.filter((x) => x.failed).length)}.`,
    '',
    r.passed
      ? 'Outcome: Amazon Transcribe meets every threshold; no Deepgram adapter is needed.'
      : 'Outcome: a threshold was missed. Per ADR-0019 build the Deepgram adapter (mip_opt_out forced), list Deepgram as a subprocessor and ask cole with a decision card.',
    '',
  ].join('\n');
}
