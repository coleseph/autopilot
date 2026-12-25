/**
 * T-908 section 4: the e2e-only modules are absent from every other build. Exports the Android
 * bundle for the prod variant and for the e2e variant (cold Metro cache each time, because the
 * resolver rule depends on APP_VARIANT) and looks for the guard's own message in the Hermes bytecode.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const APP = fileURLToPath(new URL('../../../apps/mobile', import.meta.url));
const MARKER = 'reaches the fake API only';
// The fake API's bearer (fake-transport.ts): a release bundle must not hold it either.
const FAKE_BEARER = 'Bearer fake.';
const work = mkdtempSync(join(tmpdir(), 'autopilot-bundle-'));
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

function bundleOf(variant: 'prod' | 'e2e'): Buffer {
  const out = join(work, variant);
  const origin = variant === 'prod' ? 'https://api.example.test' : 'http://10.0.2.2:4310';
  const run = spawnSync(
    'pnpm',
    ['exec', 'expo', 'export', '--clear', '--platform', 'android', '--output-dir', out],
    {
      cwd: APP,
      encoding: 'utf8',
      timeout: 280_000,
      env: {
        ...process.env,
        APP_VARIANT: variant,
        // A prod build must name its release (T-939): mobile-v1.0.0+1.
        ...(variant === 'prod' ? { APP_VERSION: '1.0.0', APP_BUILD_NUMBER: '1000001' } : {}),
        API_ORIGIN: origin,
        WEB_ORIGIN: origin,
        EXPO_OFFLINE: '1',
        EXPO_NO_TELEMETRY: '1',
        CI: '1',
      },
    },
  );
  expect(run.status, run.stderr).toBe(0);
  const dir = join(out, '_expo/static/js/android');
  const file = readdirSync(dir).find((f) => f.endsWith('.hbc'));
  return readFileSync(join(dir, file ?? 'missing.hbc'));
}

describe('e2e-only code in the bundle (T-908 section 4)', () => {
  it('is absent from the prod bundle', () => {
    const prod = bundleOf('prod');
    expect(prod.includes(MARKER)).toBe(false);
    expect(prod.includes(FAKE_BEARER)).toBe(false);
  }, 300_000);

  it('is present in the e2e bundle, so the check above can fail', () => {
    const e2e = bundleOf('e2e');
    expect(e2e.includes(MARKER)).toBe(true);
    expect(e2e.includes(FAKE_BEARER)).toBe(true);
  }, 300_000);
});
