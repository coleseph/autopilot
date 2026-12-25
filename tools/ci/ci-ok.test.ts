import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Runs the real `ci-ok` step script from ci.yml against a made-up `needs` context. */
const text = readFileSync('.github/workflows/ci.yml', 'utf8');
const block = /- name: Every required job succeeded[\s\S]*?run: \|\n((?: {10}.*\n?)+)/u.exec(text);
const script = (block?.[1] ?? '').replace(/^ {10}/gmu, '');
const CORE = ['install', 'typecheck', 'lint', 'unit', 'mobile-changes'];

interface Case {
  readonly mobile?: string;
  readonly changed?: boolean;
  readonly tested?: string;
  readonly slow?: string;
  readonly event?: string;
  readonly done?: string;
}

/** A pull request by default: `tested` and `slow` are skipped there. */
function run(core: Record<string, string>, c: Case = {}): number | null {
  const results = {
    ...core,
    tested: c.tested ?? 'skipped',
    slow: c.slow ?? 'skipped',
    'mobile-test': c.mobile ?? 'skipped',
  };
  const needs = Object.fromEntries(Object.entries(results).map(([k, result]) => [k, { result }]));
  return spawnSync('bash', ['-ec', script], {
    env: {
      ...process.env,
      NEEDS: JSON.stringify(needs),
      MOBILE_CHANGED: String(c.changed ?? false),
      TESTED: c.done ?? '',
      EVENT: c.event ?? 'pull_request',
    },
    stdio: 'ignore',
  }).status;
}
const all = (result: string): Record<string, string> =>
  Object.fromEntries(CORE.map((k) => [k, result]));
const ok = all('success');
const MAIN: Case = { event: 'push', tested: 'success', slow: 'success' };

describe('ci-ok (T-903)', () => {
  it('fails when the needs context is empty or unreadable (T-809)', () => {
    for (const NEEDS of ['', '{}', 'null', 'not json'])
      expect(
        spawnSync('bash', ['-ec', script], {
          env: { ...process.env, NEEDS, MOBILE_CHANGED: 'false', EVENT: 'push', TESTED: 'true' },
          stdio: 'ignore',
        }).status,
      ).not.toBe(0);
  });
  it('found the step script', () => {
    expect(script).toContain('MOBILE_CHANGED');
  });
  it('passes when mobile is untouched and its job was skipped', () => {
    expect(run(ok)).toBe(0);
  });
  it('passes when mobile changed and its job succeeded', () => {
    expect(run(ok, { mobile: 'success', changed: true })).toBe(0);
  });
  it('fails when mobile changed but its job was skipped or failed', () => {
    expect(run(ok, { mobile: 'skipped', changed: true })).not.toBe(0);
    expect(run(ok, { mobile: 'failure', changed: true })).not.toBe(0);
  });
  it('fails when mobile is untouched but its job ran and failed', () => {
    expect(run(ok, { mobile: 'failure' })).not.toBe(0);
  });
  it('fails when a non-mobile job was skipped, even on a non-mobile change', () => {
    expect(run({ ...ok, lint: 'skipped' })).not.toBe(0);
    expect(run({ ...ok, unit: 'failure' })).not.toBe(0);
    expect(run({ ...ok, unit: 'cancelled' }, { mobile: 'success', changed: true })).not.toBe(0);
  });
  it('needs the slow tests everywhere but on a pull request (T-809)', () => {
    expect(run(ok, MAIN)).toBe(0);
    for (const slow of ['skipped', 'failure', 'cancelled'])
      expect(run(ok, { ...MAIN, slow })).not.toBe(0);
    expect(run(ok, { ...MAIN, tested: 'failure' })).not.toBe(0);
    expect(run(ok, { slow: 'failure' })).not.toBe(0);
  });
  it('passes with nothing run only when main holds what the train tested (T-809)', () => {
    const skipped: Case = { event: 'push', tested: 'success', slow: 'skipped' };
    expect(run(all('skipped'), { ...skipped, done: 'true' })).toBe(0);
    expect(run(all('skipped'), { ...skipped, done: 'false' })).not.toBe(0);
    expect(run(all('skipped'), { ...skipped, tested: 'failure', done: 'true' })).not.toBe(0);
    expect(run(all('skipped'), { done: 'true' })).not.toBe(0);
  });
});
