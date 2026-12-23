/**
 * The responsive shell: drawer, account menu, phone widths (T-719 part 2).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NAV_SECTIONS } from '../src/lib/nav.js';
import { PAGES, settled, startDefaultServer } from './support/harness.js';

let browser: Browser;
let base = '';
let server: ChildProcess;

beforeAll(async () => {
  const app = await startDefaultServer();
  base = app.base;
  server = app.server;
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
  server.kill();
});

describe('responsive shell (T-719 part 2)', () => {
  const PHONE = { width: 390, height: 844 };

  it('on a phone the page title is above the fold and no nav link shows before Menu is pressed', async () => {
    const page = await (await browser.newContext({ viewport: PHONE })).newPage();
    await page.goto(`${base}/jobs`);
    await page.locator('h1').waitFor();
    const box = await page.locator('h1').boundingBox();
    expect(box?.y ?? 9999).toBeLessThan(160);
    expect(await page.getByRole('link', { name: 'Applications', exact: true }).isVisible()).toBe(
      false,
    );
    await page.close();
  });

  it('the drawer opens from Menu, traps focus, closes on Escape and returns focus', async () => {
    const page = await (await browser.newContext({ viewport: PHONE })).newPage();
    await page.goto(`${base}/jobs`);
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    await menu.waitFor();
    await menu.click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await drawer.waitFor();
    expect(await menu.getAttribute('aria-expanded')).toBe('true');
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab');
      // The platform keeps focus inside the dialog; at the ends it may rest on the browser itself
      // (activeElement is then the body), but never on the page behind.
      const behind = await drawer.evaluate((d) => {
        const a = document.activeElement;
        return a !== null && a !== document.body && !d.contains(a);
      });
      expect(behind).toBe(false);
    }
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    expect(await menu.evaluate((b) => b === document.activeElement)).toBe(true);
    await page.close();
  });

  it('following a link in the drawer closes it', async () => {
    const page = await (await browser.newContext({ viewport: PHONE })).newPage();
    await page.goto(`${base}/jobs`);
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await drawer.getByRole('link', { name: 'Applications', exact: true }).click();
    await page.waitForURL('**/applications');
    await drawer.waitFor({ state: 'hidden' });
    await page.close();
  });

  it('without JavaScript the Menu control is a link to a page with the same navigation', async () => {
    const ctx = await browser.newContext({ viewport: PHONE, javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.goto(`${base}/jobs`);
    await page.getByRole('link', { name: 'Menu' }).click();
    await page.waitForURL('**/menu');
    for (const s of NAV_SECTIONS)
      expect(await page.getByRole('link', { name: s.label, exact: true }).count()).toBeGreaterThan(
        0,
      );
    await ctx.close();
  });

  it('on a desktop the sidebar shows and the Menu button does not', async () => {
    const page = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    await page.goto(`${base}/jobs`);
    await page.locator('h1').waitFor();
    expect(await page.getByRole('link', { name: 'Applications', exact: true }).isVisible()).toBe(
      true,
    );
    expect(await page.getByRole('button', { name: 'Menu', exact: true }).isVisible()).toBe(false);
    await page.close();
  });

  it.each(['light', 'dark'])(
    'every shell page has no axe violations in the %s theme',
    async (theme) => {
      const ctx = await browser.newContext();
      await ctx.addCookies([{ name: 'ap_theme', value: theme, url: base }]);
      const page = await ctx.newPage();
      for (const path of [...PAGES, '/menu']) {
        await page.goto(base + path);
        await page.locator('h1').waitFor();
        expect(await page.locator('html').getAttribute('data-theme')).toBe(theme);
        const results = await new AxeBuilder({ page: await settled(page) })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze();
        expect(
          results.violations.map((v) => `${v.id}: ${v.help}`),
          path,
        ).toEqual([]);
      }
      await ctx.close();
    },
  );

  it('no element on any shell page has a style attribute', async () => {
    const page = await (await browser.newContext({ viewport: PHONE })).newPage();
    for (const path of PAGES) {
      await page.goto(base + path);
      await page.locator('h1').waitFor();
      // Next's route announcer (a visually hidden live region) is the one framework element
      // that sets style attributes; they are applied by script, which the CSP does not restrict.
      const styled = await page.$$eval('[style]', (els) =>
        els
          .filter((e) => {
            const root = e.getRootNode();
            const host = root instanceof ShadowRoot ? root.host.tagName : '';
            return host !== 'NEXT-ROUTE-ANNOUNCER' && e.tagName !== 'NEXT-ROUTE-ANNOUNCER';
          })
          .map((e) => `${e.tagName} ${e.getAttribute('style') ?? ''}`),
      );
      expect(styled, path).toEqual([]);
    }
    await page.close();
  });

  it('the top-bar account button has an accessible name at phone width', async () => {
    const page = await (
      await browser.newContext({ viewport: { width: 375, height: 800 } })
    ).newPage();
    await page.goto(`${base}/jobs`);
    await page.locator('h1').waitFor();
    const button = page.getByRole('button', { name: /Your account/ });
    expect(await button.count()).toBe(1);
    expect(await button.isVisible()).toBe(true);
    await page.close();
  });

  it('the account menu opens, closes on Escape and returns focus', async () => {
    const page = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    await page.goto(`${base}/jobs`);
    const button = page.locator('.ap-shell__nav .ap-account__button');
    await button.click();
    expect(await button.getAttribute('aria-expanded')).toBe('true');
    await page.keyboard.press('Escape');
    expect(await button.getAttribute('aria-expanded')).toBe('false');
    expect(await button.evaluate((b) => b === document.activeElement)).toBe(true);
    await page.close();
  });
});
