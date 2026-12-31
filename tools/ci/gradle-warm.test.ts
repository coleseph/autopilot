/**
 * Main's queue stops on one Gradle plugin-portal miss (foojay-resolver-convention, twice on
 * 12-26). Every Android build first resolves the build's plugins and dependencies with
 * tools/ci/gradle-warm.sh, which retries only that network step; the build itself runs once.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const read = (p: string): string => readFileSync(root(p), 'utf8');
const script = root('tools/ci/gradle-warm.sh');
const tmp = mkdtempSync(join(tmpdir(), 'gradle-warm-'));
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** A fake gradlew that fails its first `fails` runs, logging each argument list. */
function fakeGradle(fails: number): { dir: string; log: string } {
  const dir = mkdtempSync(join(tmp, 'proj-'));
  const log = join(dir, 'calls.log');
  writeFileSync(
    join(dir, 'gradlew'),
    `#!/usr/bin/env bash\necho "$*" >> "${log}"\nn=$(wc -l < "${log}")\n[ "$n" -gt ${String(fails)} ]\n`,
  );
  chmodSync(join(dir, 'gradlew'), 0o755);
  return { dir, log };
}
const run = (dir: string) =>
  spawnSync('bash', [script], { cwd: dir, env: { ...process.env, GRADLE_WARM_PAUSE: '0' } });

describe('gradle-warm.sh', () => {
  it('retries a failed resolution and succeeds on a later try', () => {
    const { dir, log } = fakeGradle(2);
    expect(run(dir).status).toBe(0);
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    expect(calls).toHaveLength(3);
    for (const c of calls) expect(c).toMatch(/^--no-daemon .*help$/u);
  });

  it('waits longer each time, seven minutes in all: a portal miss outlasts a minute', () => {
    const { dir } = fakeGradle(9);
    const waits = join(dir, 'waits.log');
    writeFileSync(join(dir, 'sleep'), `#!/usr/bin/env bash\necho "$1" >> "${waits}"\n`);
    chmodSync(join(dir, 'sleep'), 0o755);
    const env = { ...process.env, PATH: `${dir}:${process.env['PATH'] ?? ''}` };
    delete env['GRADLE_WARM_PAUSE'];
    expect(spawnSync('bash', [script], { cwd: dir, env }).status).not.toBe(0);
    const seconds = readFileSync(waits, 'utf8').trim().split('\n').map(Number);
    expect(seconds).toEqual([20, 60, 120, 220]);
  });

  it('fails after five tries, and never runs a build task', () => {
    const { dir, log } = fakeGradle(9);
    expect(run(dir).status).not.toBe(0);
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    expect(calls).toHaveLength(5);
    expect(calls.join('\n')).not.toMatch(/assemble|bundle/u);
  });
});

describe('every Android build warms Gradle first', () => {
  for (const [file, task] of [
    ['.github/workflows/slow.yml', 'assembleDebug'],
    ['.github/workflows/mobile.yml', 'assembleRelease'],
    ['.github/workflows/mobile-build.yml', 'bundleRelease'],
  ] as const) {
    it(`${file} runs gradle-warm.sh before ./gradlew ${task}`, () => {
      const text = read(file);
      const warm = text.indexOf('tools/ci/gradle-warm.sh');
      expect(warm, file).toBeGreaterThan(0);
      expect(text.indexOf(`./gradlew ${task}`), file).toBeGreaterThan(warm);
    });
  }
});
