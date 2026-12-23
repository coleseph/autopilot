/**
 * Outreach contacts and opt-out (T-604).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settled, startDefaultServer } from './support/harness.js';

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

describe('outreach contacts and opt-out (T-604)', () => {
  const axe = async (page: Awaited<ReturnType<Browser['newPage']>>) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('the contacts page has its add form, an honest unavailable state, and no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/contacts`);
    await page.locator('h1').waitFor();
    expect(await page.getByRole('heading', { name: 'Add a contact' }).count()).toBe(1);
    expect(await page.locator('main').innerText()).toContain('Could not load your contacts');
    expect(await axe(page)).toEqual([]);
    await page.close();
  });

  it('the opt-out page needs no session, rejects a bad address, and has no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/optout`);
    await page.locator('h1').waitFor();
    expect(new URL(page.url()).pathname).toBe('/optout');
    expect(await axe(page)).toEqual([]);
    await page.getByLabel('Your email address').fill('not-an-address@x');
    await page.getByRole('button', { name: 'Stop emails to this address' }).click();
    await page.waitForURL(/\/optout\?result=/);
    expect(await page.locator('main').innerText()).toMatch(/unavailable|valid email/);
    expect(await axe(page)).toEqual([]);
    await page.close();
  });
});
