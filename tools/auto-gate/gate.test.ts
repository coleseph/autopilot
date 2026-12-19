import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { check, missing, validate, type GateStatus } from './gate.ts';

const base = (): GateStatus => ({
  fixtureSoak: { consecutiveCleanRuns: 0, lastRunOn: null, commit: null },
  supervisedRuns: { count: 0, lastRunOn: null },
  watchdogReviewOn: null,
  openedForOthersOn: null,
});
const met = (): GateStatus => ({
  fixtureSoak: { consecutiveCleanRuns: 100, lastRunOn: '2027-01-10', commit: 'abc1234' },
  supervisedRuns: { count: 20, lastRunOn: '2027-01-12' },
  watchdogReviewOn: '2027-01-13',
  openedForOthersOn: null,
});

describe('T-409 go-live gate', () => {
  it('starts closed with everything missing', () => {
    expect(missing(base())).toHaveLength(3);
    expect(check(base())).toEqual([]);
  });

  it('is met only with 100 soak runs, 20 supervised runs and a watchdog review', () => {
    expect(missing(met())).toEqual([]);
    const s99 = met();
    s99.fixtureSoak.consecutiveCleanRuns = 99;
    expect(missing(s99)).toHaveLength(1);
    const s19 = met();
    s19.supervisedRuns.count = 19;
    expect(missing(s19)).toHaveLength(1);
    const noReview = met();
    noReview.watchdogReviewOn = null;
    expect(missing(noReview)).toEqual(['watchdog review not recorded']);
  });

  it('refuses a file that says opened-for-others without the evidence', () => {
    const s = base();
    s.openedForOthersOn = '2027-02-01';
    expect(check(s)).toHaveLength(3);
    const ok = met();
    ok.openedForOthersOn = '2027-02-01';
    expect(check(ok)).toEqual([]);
  });

  it('rejects malformed counts and dates, and a soak with no commit', () => {
    const s = base();
    s.supervisedRuns.count = -1;
    s.watchdogReviewOn = '13/01/2027';
    s.fixtureSoak.consecutiveCleanRuns = 5;
    expect(validate(s)).toHaveLength(3);
  });

  it('the checked-in status file is well-formed and consistent', () => {
    const file = JSON.parse(
      readFileSync('docs/security/auto-runner/gate-status.json', 'utf8'),
    ) as GateStatus;
    expect(check(file)).toEqual([]);
  });

  it('the global auto_runner flag defaults off unless the gate says it was opened', () => {
    const file = JSON.parse(
      readFileSync('docs/security/auto-runner/gate-status.json', 'utf8'),
    ) as GateStatus;
    const compose = readFileSync('apps/api/src/compose.ts', 'utf8');
    const on = /key: 'auto_runner', defaultValue: true/.test(compose);
    if (on) expect(file.openedForOthersOn).not.toBeNull();
    expect(/key: 'auto_runner'/.test(compose)).toBe(true);
  });
});
