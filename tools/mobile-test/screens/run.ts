/**
 * `pnpm --filter @autopilot/mobile screens` (T-908 L3, AC 1): photographs every screen in
 * apps/mobile/e2e/screens.manifest.ts at 390 and 430 wide, light and dark, using only Node and the
 * pre-installed Chromium, so it works in a cloud session with no emulator. Steps: start the fake
 * API, export the web bundle against its origin, serve it on loopback, capture each entry, then
 * fail on any fake-API violation or any outside request.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { INSIGHT_SCENARIOS } from '../fixtures/insights.js';
import { INTERVIEW_SCENARIOS } from '../fixtures/interviews.js';
import { assertNoViolations, startFakeApi } from '../fake-api/server.js';
import { capture } from './capture.js';
import { exportWeb } from './export-web.js';
import { loadManifest, SCHEMES, shotName, VIEWPORTS } from './manifest.js';
import { startStaticServer } from './static-server.js';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const APP = join(ROOT, 'apps/mobile');

export interface ScreensResult {
  readonly files: string[];
}

export async function runScreens(
  options: { outDir?: string; manifest?: string } = {},
): Promise<ScreensResult> {
  const outDir = options.outDir ?? join(APP, 'e2e/__screenshots__');
  const entries = await loadManifest(options.manifest ?? join(APP, 'e2e/screens.manifest.ts'));
  mkdirSync(outDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'autopilot-screens-'));
  const api = await startFakeApi([...INSIGHT_SCENARIOS, ...INTERVIEW_SCENARIOS]);
  const files: string[] = [];
  try {
    await exportWeb(APP, join(work, 'web'), api.origin);
    const site = await startStaticServer(join(work, 'web'));
    const browser = await chromium.launch();
    try {
      for (const entry of entries) {
        api.scenario(entry.scenario);
        for (const { width, height } of VIEWPORTS) {
          for (const scheme of SCHEMES) {
            const file = join(outDir, shotName(entry, width, scheme));
            await capture(browser, {
              url: `${site.origin}${entry.route}`,
              ready: entry.ready,
              width,
              height,
              scheme,
              file,
            });
            files.push(file);
          }
        }
        assertNoViolations(api);
      }
    } finally {
      await browser.close();
      await site.close();
    }
  } finally {
    await api.close();
    rmSync(work, { recursive: true, force: true });
  }
  return { files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runScreens().then(
    ({ files }) => {
      process.stdout.write(`screens: wrote ${files.length} screenshots\n`);
    },
    (err: unknown) => {
      process.stderr.write(`screens failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
