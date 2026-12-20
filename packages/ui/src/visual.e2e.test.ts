/**
 * T-719 section 10 (AC 1 and 4): every gallery component passes axe (WCAG 2.2 AA) in both themes
 * at desktop and phone widths, and matches its screenshot baseline. The page is served with a CSP
 * like the app's (`style-src 'self'`), so an inline style would be blocked and show up as a diff.
 * Baselines live in packages/ui/src/__screenshots__ and come from CI (fonts differ between machines):
 * a failing CI run prints each actual image as a SCREENSHOT line; decode and commit it. UPDATE_SCREENSHOTS=1 writes locally.
 */
import AxeBuilder from '@axe-core/playwright';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { chromium, type Browser } from 'playwright';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as ui from './index.js';
import { GALLERY } from './visual/gallery.js';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const SHOTS = `${SRC}__screenshots__`;
const CSP = "default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'";
const TOLERANCE = 0.001; // fraction of pixels allowed to differ
const THEMES = ['light', 'dark'] as const;
const WIDTHS = [1280, 390] as const;
let server: Server;
let base = '';
let browser: Browser;

function page(id: string): string {
  const entry = GALLERY.find((e) => e.id === id);
  if (!entry) return '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${id}</title>
<link rel="stylesheet" href="/styles.css"></head><body><main id="main" class="ap-gallery" data-gallery="${id}">
<h1>${id}</h1>${renderToStaticMarkup(entry.render() as never)}</main></body></html>`;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const css = /^\/(styles\.css|css\/[a-z-]+\.css)$/u.exec(url.pathname);
    if (css) {
      const file = css[1] === 'styles.css' ? 'styles.css' : css[1];
      res.writeHead(200, { 'content-type': 'text/css', 'content-security-policy': CSP });
      res.end(readFileSync(`${SRC}${file}`));
      return;
    }
    const id = /^\/c\/([a-z-]+)$/u.exec(url.pathname)?.[1] ?? '';
    const html = page(id);
    res.writeHead(html ? 200 : 404, {
      'content-type': 'text/html',
      'content-security-policy': CSP,
    });
    res.end(html);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  browser = await chromium.launch();
});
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

describe('component gallery', () => {
  it('has an entry for every component the package exports', () => {
    const covered = new Set(GALLERY.flatMap((e) => e.covers));
    const components = Object.keys(ui).filter((k) => /^[A-Z]/u.test(k));
    expect(components.filter((c) => !covered.has(c))).toEqual([]);
  });

  describe.each(GALLERY.map((e) => e.id))('%s', (id) => {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        it(`passes axe in ${theme} at ${width}px`, async () => {
          const ctx = await browser.newContext({
            viewport: { width, height: 800 },
            colorScheme: theme,
          });
          const p = await ctx.newPage();
          await p.goto(`${base}/c/${id}`);
          const results = await new AxeBuilder({ page: p })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
            .analyze();
          await ctx.close();
          expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
        });
      }
      it(`matches its ${theme} screenshot`, async () => {
        const ctx = await browser.newContext({
          viewport: { width: 1280, height: 600 },
          colorScheme: theme,
          deviceScaleFactor: 1,
        });
        const p = await ctx.newPage();
        await p.goto(`${base}/c/${id}`);
        const shot = await p.locator('[data-gallery]').screenshot({ animations: 'disabled' });
        await ctx.close();
        const file = `${SHOTS}/${id}.${theme}.png`;
        if (process.env.UPDATE_SCREENSHOTS === '1' || !existsSync(file)) {
          if (process.env.UPDATE_SCREENSHOTS !== '1') {
            if (process.env.CI)
              console.log(`SCREENSHOT ${id}.${theme}.png ${shot.toString('base64')}`);
            throw new Error(`No baseline ${file}. Run with UPDATE_SCREENSHOTS=1 on Linux.`);
          }
          mkdirSync(SHOTS, { recursive: true });
          writeFileSync(file, shot);
          return;
        }
        const fraction = differs(shot, readFileSync(file));
        // Baselines must come from CI's Chromium and fonts. A failing CI run prints the actual
        // image so it can be committed as the new baseline (see docs/design/T-719.md section 10).
        if (fraction > TOLERANCE && process.env.CI)
          console.log(`SCREENSHOT ${id}.${theme}.png ${shot.toString('base64')}`);
        expect(fraction).toBeLessThanOrEqual(TOLERANCE);
      });
    }
  });
});
