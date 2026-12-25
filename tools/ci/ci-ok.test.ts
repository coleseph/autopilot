import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Runs the real `ci-ok` step script from ci.yml against a made-up `needs` context. */
const text = readFileSync('.github/workflows/ci.yml', 'utf8');
const block = /- name: Every required job succeeded[\s\S]*?run: \|\n((?: {10}.*\n?)+)/u.exec(text);
const script = (block?.[1] ?? '').replace(/^ {10}/gmu, '');
const MOBILE = ['mobile-test', 'mobile-android', 'mobile-release'];
const CORE = ['install', 'typecheck', 'lint', 'unit', 'mobile-changes'];

function run(core: Record<string, string>, mobile: string, changed: boolean): number | null {
  const needs: Record<string, { result: string }> = {};
  for (const [k, v] of Object.entries(core)) needs[k] = { result: v };
  for (const k of MOBILE) needs[k] = { result: mobile };
  return spawnSync('bash', ['-c', script], {
    env: { ...process.env, NEEDS: JSON.stringify(needs), MOBILE_CHANGED: String(changed) },
    stdio: 'ignore',
  }).status;
}
const ok = Object.fromEntries(CORE.map((k) => [k, 'success']));

describe('ci-ok (T-903)', () => {
  it('fails when the needs context is empty or unreadable (T-809)', () => {
    for (const NEEDS of ['', '{}', 'null', 'not json'])
      expect(
        spawnSync('bash', ['-ec', script], {
          env: { ...process.env, NEEDS, MOBILE_CHANGED: 'false' },
          stdio: 'ignore',
        }).status,
      ).not.toBe(0);
  });
  it('found the step script', () => {
    expect(script).toContain('MOBILE_CHANGED');
  });
  it('passes when mobile is untouched and its jobs were skipped', () => {
    expect(run(ok, 'skipped', false)).toBe(0);
  });
  it('passes when mobile changed and its jobs succeeded', () => {
    expect(run(ok, 'success', true)).toBe(0);
  });
  it('fails when mobile changed but a mobile job was skipped or failed', () => {
    expect(run(ok, 'skipped', true)).not.toBe(0);
    expect(run(ok, 'failure', true)).not.toBe(0);
  });
  it('fails when mobile is untouched but its jobs ran and failed', () => {
    expect(run(ok, 'failure', false)).not.toBe(0);
  });
  it('fails when a non-mobile job was skipped, even on a non-mobile change', () => {
    expect(run({ ...ok, lint: 'skipped' }, 'skipped', false)).not.toBe(0);
    expect(run({ ...ok, unit: 'failure' }, 'skipped', false)).not.toBe(0);
    expect(run({ ...ok, unit: 'cancelled' }, 'success', true)).not.toBe(0);
  });
});
