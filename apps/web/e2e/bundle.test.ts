/**
 * The production web bundle holds no test fixture (T-727 AC 5, F-23). Builds the app the way
 * production does (no AUTOPILOT_E2E_BUILD) into its own directory and looks for a sentence from
 * each fixture source in every emitted file. A second, flagged build proves the check can fail.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const CWD = fileURLToPath(new URL('..', import.meta.url));

/** One sentence from each fixture data source, and the file that holds it. */
const MARKERS: readonly [string, string][] = [
  ['src/practice/fixture.ts', 'Tell me about a time you disagreed with a teammate.'],
  ['src/today/insight-fixture.ts', 'Fresh postings are replying more often'],
  ['src/e2e-sources.ts', 'e2e-user'],
];

function build(dir: string, flagged: boolean): void {
  rmSync(join(CWD, dir), { recursive: true, force: true });
  const r = spawnSync('pnpm', ['exec', 'next', 'build', '--webpack'], {
    cwd: CWD,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_DIST_DIR: dir,
      AUTOPILOT_E2E_BUILD: flagged ? '1' : '',
    },
    stdio: 'inherit',
  });
  if (r.status !== 0) throw new Error(`next build failed (${dir})`);
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

function haystack(dir: string): string {
  return files(join(CWD, dir))
    .filter((f) => /\.(js|mjs|cjs|json|html|rsc)$/.test(f))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
}

const PROD = '.next-bundle-prod';
const TEST = '.next-bundle-flagged';

afterAll(() => {
  for (const d of [PROD, TEST]) rmSync(join(CWD, d), { recursive: true, force: true });
});

describe('fixtures stay out of the production bundle (T-727)', () => {
  it('the markers really are in the fixture sources', () => {
    for (const [file, text] of MARKERS)
      expect(readFileSync(join(CWD, file), 'utf8'), file).toContain(text);
  });

  it('a normal build contains none of them, and a test build does (so the check can fail)', () => {
    build(PROD, false);
    const prod = haystack(PROD);
    expect(prod.length).toBeGreaterThan(100_000);
    for (const [, text] of MARKERS) expect(prod, text).not.toContain(text);

    build(TEST, true);
    const flagged = haystack(TEST);
    for (const [, text] of MARKERS) expect(flagged, text).toContain(text);
  }, 240_000);
});
