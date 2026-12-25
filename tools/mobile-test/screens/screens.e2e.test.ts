/**
 * T-908 criterion 1: `screens` writes screenshots with no emulator. Runs the real pipeline (Expo web
 * export, loopback server, Chromium) for the committed manifest into a temp directory and checks
 * each file is a PNG at the viewport width times the device scale factor.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadManifest, SCHEMES, shotName, VIEWPORTS } from './manifest.js';
import { runScreens } from './run.js';

const out = mkdtempSync(join(tmpdir(), 'autopilot-screens-out-'));
afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

describe('pnpm screens (T-908 criterion 1)', () => {
  it('writes one PNG per screen, width, and colour scheme', async () => {
    const { files } = await runScreens({ outDir: out });
    // One file per manifest entry, width and scheme, so a new screen never has to edit this list.
    const entries = await loadManifest(join(process.cwd(), 'apps/mobile/e2e/screens.manifest.ts'));
    const expected = entries.flatMap((entry) =>
      VIEWPORTS.flatMap(({ width }) => SCHEMES.map((scheme) => shotName(entry, width, scheme))),
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(files.map((f) => basename(f)).sort()).toEqual(expected.sort());
    for (const file of files) {
      const png = readFileSync(file);
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      const width = png.readUInt32BE(16);
      expect(width === 390 * 3 || width === 430 * 3).toBe(true);
      expect(png.length).toBeGreaterThan(2_000);
    }
  }, 240_000);
});
