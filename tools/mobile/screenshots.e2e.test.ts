/**
 * T-907 screenshots (acceptance criterion 3): every component in the gallery is drawn in light, dark
 * and 200% text, on a 390 pt wide phone screen, through react-native-web in Chromium. The native
 * components are the same files the app uses; only the renderer differs, so these catch layout,
 * colour and text-growth regressions, not iOS or Android font metrics (those stay with T-945's
 * device checks). Baselines live in apps/mobile/src/ui/__screenshots__ and come from CI (fonts
 * differ between machines): a failing CI run prints each actual image as a SCREENSHOT line; decode
 * and commit it. UPDATE_SCREENSHOTS=1 writes locally.
 */
import { build } from 'esbuild';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MOBILE = `${ROOT}apps/mobile`;
const SHOTS = `${MOBILE}/src/ui/__screenshots__`;
const TOLERANCE = 0.001; // fraction of pixels allowed to differ
const STATES = [
  { name: 'light', theme: 'light', scale: 1 },
  { name: 'dark', theme: 'dark', scale: 1 },
  { name: 'text200', theme: 'light', scale: 2 },
] as const;
const WIDTH = 390;
// pngjs is packages/ui's dependency (its visual test uses it too); borrow it rather than add a second.
interface Decoded {
  width: number;
  height: number;
  data: Uint8Array;
}
const { PNG } = createRequire(`${ROOT}packages/ui/package.json`)('pngjs') as {
  PNG: { sync: { read: (buf: Buffer) => Decoded } };
};
const requireFromMobile = createRequire(`${MOBILE}/package.json`);
let server: Server;
let base = '';
let browser!: Browser;
let js = '';

async function setup(): Promise<void> {
  const bundle = await build({
    entryPoints: [`${ROOT}tools/mobile/gallery-entry.mjs`],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    logLevel: 'silent',
    absWorkingDir: MOBILE,
    nodePaths: [`${MOBILE}/node_modules`],
    resolveExtensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.js', '.mjs', '.json'],
    mainFields: ['browser', 'module', 'main'],
    conditions: ['browser'],
    loader: { '.js': 'jsx' },
    alias: {
      'react-native': `${ROOT}tools/mobile/react-native-shim.mjs`,
      'react-native-web-real': requireFromMobile.resolve('react-native-web'),
      '@react-native/assets-registry/registry': `${ROOT}tools/mobile/assets-registry-stub.mjs`,
      'expo-haptics': `${ROOT}tools/mobile/haptics-stub.mjs`,
    },
    define: { 'process.env.NODE_ENV': '"production"', __DEV__: 'false' },
  });
  js = bundle.outputFiles[0]?.text ?? '';
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/gallery.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(js);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>gallery</title></head><body><div id="root"></div><script src="/gallery.js"></script></body></html>',
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  browser = await chromium.launch();
}
interface Meta {
  gallery: { id: string; covers: string[] }[];
  parity: Record<string, { kind: string; exports?: string[] }>;
}
// Vitest cannot parse react-native's Flow source, so the gallery's ids and the parity table are read
// from the bundled page instead of imported.
await setup();
const meta = await (async (): Promise<Meta> => {
  const p = await browser.newPage();
  await p.goto(base);
  await p.locator('html[data-ready="true"]').waitFor({ state: 'attached' });
  const m = await p.evaluate<Meta>('window.__META');
  await p.close();
  return m;
})();
const GALLERY = meta.gallery;
const PARITY = meta.parity;

afterAll(async () => {
  await browser.close();
  await new Promise((r) => server.close(r));
});

function differs(a: Buffer, b: Buffer): number {
  const x = PNG.sync.read(a);
  const y = PNG.sync.read(b);
  if (x.width !== y.width || x.height !== y.height) return 1;
  let diff = 0;
  for (let i = 0; i < x.data.length; i += 4) {
    const d =
      Math.abs((x.data[i] ?? 0) - (y.data[i] ?? 0)) +
      Math.abs((x.data[i + 1] ?? 0) - (y.data[i + 1] ?? 0)) +
      Math.abs((x.data[i + 2] ?? 0) - (y.data[i + 2] ?? 0));
    if (d > 24) diff++;
  }
  return diff / (x.width * x.height);
}

/** True when every pixel is the same colour: a crashed render leaves only the background. */
function blank(png: Buffer): boolean {
  const { data } = PNG.sync.read(png);
  for (let i = 4; i < data.length; i += 4)
    if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) return false;
  return true;
}

describe('native component gallery', () => {
  it('T-907 screenshots: every built component appears in the gallery', () => {
    const covered = new Set(GALLERY.flatMap((e) => e.covers));
    // Hooks and helpers have nothing to draw; a row needs an entry when it names a component.
    const missing = Object.entries(PARITY)
      .filter(([name, row]) => row.kind !== 'none' && row.kind !== 'shared' && /^[A-Z]/u.test(name))
      .filter(([, row]) => row.exports === undefined || row.exports.some((e) => /^[A-Z]/u.test(e)))
      .map(([name, row]) => [name, ...(row.exports ?? [])])
      .filter((names) => !names.some((n) => covered.has(n)))
      .map((names) => names[0]);
    expect(missing).toEqual([]);
  });

  describe.each(GALLERY.map((e) => e.id))('%s', (id) => {
    for (const state of STATES) {
      it(`T-907 screenshots: ${state.name} matches its baseline and does not scroll sideways`, async () => {
        const ctx = await browser.newContext({
          viewport: { width: WIDTH, height: 800 },
          colorScheme: state.theme,
          deviceScaleFactor: 1,
        });
        const p = await ctx.newPage();
        const errors: string[] = [];
        p.on('pageerror', (e) => errors.push(e.message));
        p.on('console', (m) => {
          if (m.type() === 'error') errors.push(m.text());
        });
        await p.goto(`${base}/?id=${id}&theme=${state.theme}&scale=${state.scale}`);
        await p.locator('html[data-ready="true"]').waitFor({ state: 'attached' });
        await p.waitForTimeout(600); // layout and the modal fade-in settle
        const overflow = await p.evaluate<number>(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth',
        );
        const shot = await p.screenshot({ fullPage: true, animations: 'disabled' });
        await ctx.close();
        expect(errors.join('\n')).toBe('');
        expect(blank(shot), 'the page drew nothing').toBe(false);
        expect(overflow, 'horizontal overflow in px').toBeLessThanOrEqual(0);
        const file = `${SHOTS}/${id}.${state.name}.png`;
        if (process.env.UPDATE_SCREENSHOTS === '1') {
          mkdirSync(SHOTS, { recursive: true });
          writeFileSync(file, shot);
          return;
        }
        if (!existsSync(file)) {
          if (process.env.CI)
            console.log(`SCREENSHOT ${id}.${state.name}.png ${shot.toString('base64')}`);
          throw new Error(`No baseline ${file}. Run with UPDATE_SCREENSHOTS=1 on Linux.`);
        }
        const fraction = differs(shot, readFileSync(file));
        if (fraction > TOLERANCE && process.env.CI)
          console.log(`SCREENSHOT ${id}.${state.name}.png ${shot.toString('base64')}`);
        expect(fraction).toBeLessThanOrEqual(TOLERANCE);
      });
    }
  });
});
