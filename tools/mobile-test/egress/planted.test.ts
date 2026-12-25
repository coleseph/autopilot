/**
 * T-908 AC 3: a planted call to an outside host fails the run, in the layers that exist so far.
 * Each case runs the planted code on purpose and asserts the run exits non-zero for the right
 * reason, so the guard is proved able to fail.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

describe('a planted outside call fails the run (T-908 AC 3)', () => {
  it('L2: a Node process under the egress guard refuses it (a literal TEST-NET address, so the connect itself is refused, not just the lookup) and counts the refusal', () => {
    const run = spawnSync(
      process.execPath,
      [
        '--import',
        './tools/system-test/egress-guard.mjs',
        '-e',
        "fetch('https://203.0.113.9/').catch(() => undefined)",
      ],
      { cwd: ROOT, encoding: 'utf8', timeout: 30_000 },
    );
    expect(run.stderr).toContain('[egress-guard] refused 203.0.113.9');
    expect(run.stderr).toMatch(/\[egress-guard\] refusals=[1-9]/);
  });

  it('L1: a jest-expo test that calls an outside host fails, even when it swallows the error', () => {
    const run = spawnSync(
      'pnpm',
      ['exec', 'jest', '--testMatch', '<rootDir>/src/testing/planted/*.planted.ts'],
      { cwd: `${ROOT}apps/mobile`, encoding: 'utf8', timeout: 120_000 },
    );
    expect(run.status).not.toBe(0);
    expect(run.stderr + run.stdout).toContain('test reached a host other than loopback');
    expect(run.stderr + run.stdout).toContain('example.invalid');
  }, 130_000);
});
