/**
 * T-409 go-live gate (docs/design/T-409.md section 10, docs/runbooks/auto-runner-gate.md).
 * The Auto lane may be switched on for anyone but its owner only when the status file records
 * 100 consecutive clean fixture runs, 20 supervised real runs and a watchdog review. CI runs
 * `check` so the file cannot claim "opened for others" without the evidence.
 * Usage: node --experimental-strip-types tools/auto-gate/gate.ts [status.json]
 */
import { readFileSync } from 'node:fs';

export const REQUIRED_FIXTURE_RUNS = 100;
export const REQUIRED_SUPERVISED_RUNS = 20;

export interface GateStatus {
  fixtureSoak: { consecutiveCleanRuns: number; lastRunOn: string | null; commit: string | null };
  supervisedRuns: { count: number; lastRunOn: string | null };
  watchdogReviewOn: string | null;
  openedForOthersOn: string | null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Problems with the file itself (shape, counts, dates). Empty means well-formed. */
export function validate(s: GateStatus): string[] {
  const out: string[] = [];
  const count = (n: unknown, what: string) => {
    if (!Number.isInteger(n) || (n as number) < 0)
      out.push(`${what} must be a non-negative integer`);
  };
  count(s.fixtureSoak.consecutiveCleanRuns, 'fixtureSoak.consecutiveCleanRuns');
  count(s.supervisedRuns.count, 'supervisedRuns.count');
  for (const [what, v] of [
    ['fixtureSoak.lastRunOn', s.fixtureSoak.lastRunOn],
    ['supervisedRuns.lastRunOn', s.supervisedRuns.lastRunOn],
    ['watchdogReviewOn', s.watchdogReviewOn],
    ['openedForOthersOn', s.openedForOthersOn],
  ] as const) {
    if (v !== null && !DATE.test(v)) out.push(`${what} must be YYYY-MM-DD or null`);
  }
  if (s.fixtureSoak.consecutiveCleanRuns > 0 && s.fixtureSoak.commit === null)
    out.push('fixtureSoak.commit must name the commit that was soaked');
  return out;
}

/** What is still missing before Auto may be opened for other users. Empty means the gate is met. */
export function missing(s: GateStatus): string[] {
  const out: string[] = [];
  if (s.fixtureSoak.consecutiveCleanRuns < REQUIRED_FIXTURE_RUNS)
    out.push(
      `fixture soak: ${String(s.fixtureSoak.consecutiveCleanRuns)} of ${String(REQUIRED_FIXTURE_RUNS)} consecutive clean runs`,
    );
  if (s.supervisedRuns.count < REQUIRED_SUPERVISED_RUNS)
    out.push(
      `supervised real runs: ${String(s.supervisedRuns.count)} of ${String(REQUIRED_SUPERVISED_RUNS)}`,
    );
  if (s.watchdogReviewOn === null) out.push('watchdog review not recorded');
  return out;
}

/** CI invariant: the file may say "opened for others" only if nothing is missing. */
export function check(s: GateStatus): string[] {
  const problems = validate(s);
  if (s.openedForOthersOn !== null) {
    for (const m of missing(s)) problems.push(`opened for others without: ${m}`);
  }
  return problems;
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  const path = process.argv[2] ?? 'docs/security/auto-runner/gate-status.json';
  const status = JSON.parse(readFileSync(path, 'utf8')) as GateStatus;
  const problems = check(status);
  for (const p of problems) console.error(p);
  const gaps = missing(status);
  console.log(gaps.length === 0 ? 'Gate met.' : `Gate not met: ${gaps.join('; ')}.`);
  process.exit(problems.length > 0 ? 1 : 0);
}
