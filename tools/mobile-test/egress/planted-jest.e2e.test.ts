/**
 * T-908 criterion 3, layer L1: a jest-expo test that calls an outside host fails the run, even when it
 * swallows the error. This starts a nested jest run (up to about two minutes), so it is in the
 * e2e project and not in every unit shard.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

describe('a planted outside call fails a jest-expo run (T-908 criterion 3, L1)', () => {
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
