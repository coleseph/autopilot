/**
 * T-908 criterion 1: `screens` writes screenshots with no emulator. Runs the real pipeline (Expo web
 * export, loopback server, Chromium) for the committed manifest into a temp directory and checks
 * each file is a PNG at the viewport width times the device scale factor.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runScreens } from './run.js';

const out = mkdtempSync(join(tmpdir(), 'autopilot-screens-out-'));
afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

describe('pnpm screens (T-908 criterion 1)', () => {
  it('writes one PNG per screen, width, and colour scheme', async () => {
    const { files } = await runScreens({ outDir: out });
    expect(files.map((f) => basename(f)).sort()).toEqual([
      'experience-empty.experience.empty.390.dark.png',
      'experience-empty.experience.empty.390.light.png',
      'experience-empty.experience.empty.430.dark.png',
      'experience-empty.experience.empty.430.light.png',
      'experience.experience.basic.390.dark.png',
      'experience.experience.basic.390.light.png',
      'experience.experience.basic.430.dark.png',
      'experience.experience.basic.430.light.png',
      'home.insights.empty.390.dark.png',
      'home.insights.empty.390.light.png',
      'home.insights.empty.430.dark.png',
      'home.insights.empty.430.light.png',
      'insights.insights.basic.390.dark.png',
      'insights.insights.basic.390.light.png',
      'insights.insights.basic.430.dark.png',
      'insights.insights.basic.430.light.png',
    ]);
    for (const file of files) {
      const png = readFileSync(file);
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      const width = png.readUInt32BE(16);
      expect(width === 390 * 3 || width === 430 * 3).toBe(true);
      expect(png.length).toBeGreaterThan(2_000);
    }
  }, 240_000);
});
