/**
 * T-904 part 2: Insights and Jobs live in `@autopilot/app-client`; the four web modules and the
 * `InsightCard` type in `today/insight.ts` are shims so that web pages and actions stay as they were
 * (D10). This test pins the shims and shrinks the list of files that still use the old paths: new
 * code imports the package, and T-905 removes an entry from `STILL_ON_OLD_PATHS` as it moves a file.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

/** The old specifier forms: the four lib modules, and `insight.js` from the today folder. */
const OLD_PATH = /from\s+['"][^'"]*(?:insights-api|insights-view|jobs-api|jobs-view)\.js['"]/u;
const OLD_INSIGHT = /from\s+['"][^'"]*(?:today\/|\.\/)insight\.js['"]/u;

/** Web files that still import through a shim. This list only shrinks. */
const STILL_ON_OLD_PATHS: readonly string[] = [
  'app/(app)/insights/actions.ts',
  'app/(app)/insights/page.tsx',
  'app/(app)/jobs/actions.ts',
  'app/(app)/jobs/page.tsx',
  'app/(app)/page.tsx',
  'e2e-sources.ts',
  'lib/moved-calls.test.ts',
  'today/insight-fixture.ts',
  'today/sections.tsx',
];

const SHIMS = [
  'lib/insights-api.ts',
  'lib/insights-view.ts',
  'lib/jobs-api.ts',
  'lib/jobs-view.ts',
  'today/insight.ts',
];

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'node_modules' && name !== '.next') out.push(...files(full));
    } else if (/\.(ts|tsx)$/u.test(name)) out.push(full);
  }
  return out;
}

describe('moved sections (T-904 part 2)', () => {
  it('only the listed files still import through the shims', () => {
    const users = files(SRC)
      .map((f) => relative(SRC, f).split('\\').join('/'))
      .filter((rel) => {
        if (SHIMS.includes(rel)) return false;
        const text = readFileSync(join(SRC, rel), 'utf8');
        return OLD_PATH.test(text) || OLD_INSIGHT.test(text);
      })
      .sort();
    expect(users).toEqual([...STILL_ON_OLD_PATHS].sort());
  });

  it('each shim only re-exports or wraps the package, and holds no view logic', () => {
    for (const rel of SHIMS) {
      const text = readFileSync(join(SRC, rel), 'utf8');
      expect(text, rel).toContain('@autopilot/app-client/');
      expect(text, rel).not.toMatch(/\bPOSTING_REPORT_|QUEUE_SKIP_REASONS|LANE_REASON_CODES/u);
    }
  });
});
