/**
 * T-908 criterion 4 and 5 as checks on .github/workflows/mobile.yml: the Android flow job is bounded at 15
 * minutes, keeps video and logs on failure, pins Maestro by version and SHA-256, and nothing in the
 * workflow retries or continues past a failure.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const text = readFileSync(
  fileURLToPath(new URL('../../../.github/workflows/mobile.yml', import.meta.url)),
  'utf8',
);

function job(name: string): string {
  const start = text.indexOf(`\n  ${name}:`);
  expect(start).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const next = /\n {2}[a-z][a-z0-9-]*:\n/.exec(rest.slice(1));
  return next ? rest.slice(0, next.index + 1) : rest;
}

describe('mobile.yml (T-908 criterion 4 and 5)', () => {
  it('bounds the Android flow job at 15 minutes and never raises it', () => {
    const m = /timeout-minutes:\s*(\d+)/.exec(job('flows-android'));
    expect(Number(m?.[1])).toBeLessThanOrEqual(15);
  });

  it('uploads video, logs and the fake API record when the flow job fails', () => {
    const j = job('flows-android');
    expect(j).toMatch(/if: failure\(\)/);
    expect(j).toMatch(/path: out/);
    expect(
      readFileSync(fileURLToPath(new URL('./run-android.sh', import.meta.url)), 'utf8'),
    ).toMatch(/logcat[\s\S]*fake-api-violations/);
  });

  it('pins Maestro by version and SHA-256 and turns analytics off', () => {
    expect(text).toMatch(/MAESTRO_VERSION: \d+\.\d+\.\d+/);
    expect(text).toMatch(/MAESTRO_SHA256: [0-9a-f]{64}/);
    expect(text).toMatch(/sha256sum -c/);
    expect(text).toMatch(/MAESTRO_CLI_NO_ANALYTICS: '1'/);
  });

  it('retries nothing and continues past nothing', () => {
    expect(text).not.toMatch(/continue-on-error/);
    expect(text).not.toMatch(/\bretry\b|max-attempts|nick-fields/i);
    const script = readFileSync(
      fileURLToPath(new URL('./run-android.sh', import.meta.url)),
      'utf8',
    );
    const code = script
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/retry|for attempt|until /);
  });

  it('runs the fake API behind the egress guard and the rerun report on every run', () => {
    const j = job('flows-android');
    expect(j).toMatch(/--import \.\/tools\/system-test\/egress-guard\.mjs/);
    expect(j).toMatch(/rerun-report\.ts/);
    expect(j).toMatch(/RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}/);
  });

  it('keeps the dialogs of a hung system app off the screen, and still names what hung', () => {
    const script = readFileSync(
      fileURLToPath(new URL('./run-android.sh', import.meta.url)),
      'utf8',
    );
    const hidden = script.indexOf('adb shell settings put global hide_error_dialogs 1');
    expect(hidden).toBeGreaterThan(-1);
    expect(hidden).toBeLessThan(script.indexOf('adb install'));
    expect(script).toMatch(/grep -E "ANR in \|/);
  });
});
