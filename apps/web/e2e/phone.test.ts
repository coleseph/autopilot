/**
 * Phone viewport e2e for the core screens (T-730). A 390x844 touch context (mobile user agent)
 * runs Today, review approve, Needs you and Inbox; every control must be tall enough to tap and
 * nothing may scroll sideways at 320 CSS px. The two checks are proven to fail on a broken page,
 * and the drawer navigation is driven by touch and by keyboard. The app is built into its own
 * directory so this file can run beside the per-screen files, which share one build.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE_PREP_PACK } from '../src/interviews/fixture.js';
import { FIXTURE_PIPELINE } from '../src/pipeline/fixture.js';
import { FIXTURE_APPLICATION_ID, FIXTURE_NEEDS_YOU_ID } from '../src/review/fixture.js';
import { horizontalOverflow, PHONE_CONTEXT, tapTargetViolations } from './phone-checks.js';

const CWD = fileURLToPath(new URL('..', import.meta.url));
const DIST = '.next-phone-e2e';
let server: ChildProcess;
let browser: Browser;
let base = '';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => {
        resolve(port);
      });
    });
  });
}

async function waitFor(url: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error(`server did not start at ${url}`);
}

beforeAll(async () => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    NEXT_DIST_DIR: DIST,
  };
  rmSync(join(CWD, DIST), { recursive: true, force: true });
  const build = spawnSync('pnpm', ['exec', 'next', 'build', '--webpack'], {
    cwd: CWD,
    env: { ...env, AUTOPILOT_E2E_BUILD: '1' },
    stdio: 'inherit',
  });
  if (build.status !== 0) throw new Error('next build failed');
  const port = await freePort();
  base = `http://127.0.0.1:${String(port)}`;
  server = spawn('pnpm', ['exec', 'next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: CWD,
    env: { ...env, AUTOPILOT_E2E_SESSION: '1', AUTOPILOT_ENV: 'test' },
    stdio: 'ignore',
  });
  await waitFor(base);
  browser = await chromium.launch();
}, 240_000);

afterAll(async () => {
  await browser.close();
  server.kill();
  rmSync(join(CWD, DIST), { recursive: true, force: true });
});

const SCREENS: readonly [string, string][] = [
  ['Today', '/'],
  ['Review approve', `/review/${FIXTURE_APPLICATION_ID}`],
  ['Needs you', `/review/${FIXTURE_NEEDS_YOU_ID}`],
  ['Inbox', '/inbox'],
];

describe('phone checks fail on a broken page (negative fixture)', () => {
  it('flags a short button and sideways scrolling', async () => {
    const page = await (await browser.newContext(PHONE_CONTEXT)).newPage();
    await page.setContent(
      '<!doctype html><meta name="viewport" content="width=device-width"><button style="height:20px">Tiny</button><div style="width:900px">wide</div>',
    );
    expect((await tapTargetViolations(page)).join('\n')).toContain('"Tiny" is 20px tall');
    expect(await horizontalOverflow(page)).toBeGreaterThan(0);
    await page.context().close();
  });

  it('passes a page with a tall button and no overflow', async () => {
    const page = await (await browser.newContext(PHONE_CONTEXT)).newPage();
    await page.setContent('<!doctype html><button style="height:48px">Fine</button>');
    expect(await tapTargetViolations(page)).toEqual([]);
    expect(await horizontalOverflow(page)).toBe(0);
    await page.context().close();
  });
});

describe('core screens on a phone', () => {
  it.each(SCREENS)('%s: every control is tappable', async (_name, path) => {
    const page = await (await browser.newContext(PHONE_CONTEXT)).newPage();
    await page.goto(base + path);
    await page.locator('h1').waitFor();
    expect(await tapTargetViolations(page)).toEqual([]);
    await page.context().close();
  });

  it.each(SCREENS)('%s: nothing scrolls sideways at 320px', async (_name, path) => {
    const ctx = await browser.newContext({
      ...PHONE_CONTEXT,
      viewport: { width: 320, height: 640 },
    });
    const page = await ctx.newPage();
    await page.goto(base + path);
    await page.locator('h1').waitFor();
    expect(await horizontalOverflow(page)).toBe(0);
    await ctx.close();
  });
});

describe('drawer navigation on a phone', () => {
  it('opens by touch, traps focus, and closes on Escape with focus back on Menu', async () => {
    const page = await (await browser.newContext(PHONE_CONTEXT)).newPage();
    await page.goto(`${base}/`);
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    await menu.waitFor();
    await menu.tap();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await drawer.waitFor();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      const behind = await drawer.evaluate((d) => {
        const a = document.activeElement;
        return a !== null && a !== document.body && !d.contains(a);
      });
      expect(behind).toBe(false);
    }
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    expect(await menu.evaluate((b) => b === document.activeElement)).toBe(true);
    await page.context().close();
  });

  it('opens from the keyboard and a tap on a link closes it', async () => {
    const page = await (await browser.newContext(PHONE_CONTEXT)).newPage();
    await page.goto(`${base}/`);
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    await menu.waitFor();
    await menu.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await drawer.waitFor();
    await drawer.getByRole('link', { name: 'Inbox', exact: true }).tap();
    await page.waitForURL('**/inbox');
    await drawer.waitFor({ state: 'hidden' });
    await page.context().close();
  });
});

/**
 * The T-720 screens, each at desktop (1280) and phone (390) width: one h1, no sideways scroll,
 * axe clean, and every control tappable on the phone. Set SCREENSHOT_DIR to also write a PNG of
 * each screen at each width, named `<screen>.<width>.png`.
 */
const T720_SCREENS: readonly [string, string][] = [
  ['today', '/'],
  ['applications-board', '/applications'],
  ['applications-table', '/applications?view=table'],
  ['application-detail', `/applications/${FIXTURE_PIPELINE[0]?.id ?? ''}`],
  ['jobs', '/jobs'],
  ['interviews', '/interviews'],
  ['interview-prep', `/interviews/${FIXTURE_PREP_PACK.itemId}/prep`],
  ['practice', '/interviews/practice'],
  ['review', `/review/${FIXTURE_APPLICATION_ID}`],
  ['onboarding', '/onboarding'],
  ['support-access', '/settings/support'],
];
const WIDTHS = [
  ['1280', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 }],
  ['390', PHONE_CONTEXT],
] as const;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

describe('T-720 screens at 1280 and 390', () => {
  for (const [width, context] of WIDTHS) {
    it.each(T720_SCREENS)(
      `%s at ${width}: one h1, no sideways scroll, axe clean`,
      async (name, path) => {
        const ctx = await browser.newContext(context);
        const page = await ctx.newPage();
        await page.goto(base + path);
        await page.locator('h1').first().waitFor();
        expect(await page.locator('h1').count()).toBe(1);
        expect(await horizontalOverflow(page)).toBe(0);
        const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
        expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
        if (width === '390') expect(await tapTargetViolations(page)).toEqual([]);
        const dir = process.env.SCREENSHOT_DIR;
        if (dir) {
          mkdirSync(dir, { recursive: true });
          await page.screenshot({ path: join(dir, `${name}.${width}.png`), fullPage: true });
        }
        await ctx.close();
      },
    );
  }
});
