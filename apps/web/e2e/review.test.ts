/**
 * Review and approve screen (T-412).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FIXTURE_APPLICATION_ID,
  FIXTURE_FIRST_COVER_ID,
  FIXTURE_NEEDS_YOU_ID,
} from '../src/review/fixture.js';
import { PHONE_CONTEXT } from './phone-checks.js';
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

describe('review and approve screen (T-412)', () => {
  const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

  it.each([FIXTURE_APPLICATION_ID, FIXTURE_NEEDS_YOU_ID])(
    '/review/%s has no axe violations',
    async (id) => {
      const page = await (await browser.newContext()).newPage();
      await page.goto(`${base}/review/${id}`);
      await page.locator('h1').waitFor();
      await page.locator('details summary', { hasText: 'Edit this line' }).first().click();
      const results = await new AxeBuilder({ page: await settled(page) })
        .withTags(AXE_TAGS)
        .analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
      await page.close();
    },
  );

  it('shows the source facts under a bullet and never shows a sensitive answer', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_APPLICATION_ID}`);
    await page.locator('summary', { hasText: 'Source facts (1)' }).first().click();
    await page.getByText('Migrated the orders database to PostgreSQL with no downtime.').waitFor();
    expect(await page.content()).not.toContain('SECRET-VALUE-NEVER-SHOWN');
    await page.close();
  });

  it('re-validates an edit: an invented number is refused, a faithful edit is saved', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_APPLICATION_ID}`);
    const first = page.locator('details', { hasText: 'Edit this line' }).first();
    await first.locator('summary').click();
    await first
      .locator('textarea')
      .fill('Moved the orders database to PostgreSQL and cut cost by 73%.');
    await first.getByRole('button', { name: 'Check and save' }).click();
    await page.getByRole('alert').getByText('That edit was not saved').first().waitFor();
    expect(await page.content()).toContain(
      'Moved the orders database to PostgreSQL with no downtime.',
    );

    const again = page.locator('details', { hasText: 'Edit this line' }).first();
    // The failed line opens itself so the user sees what to fix.
    expect(await again.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);
    await again
      .locator('textarea')
      .fill('Moved the orders database to PostgreSQL without downtime.');
    await again.getByRole('button', { name: 'Check and save' }).click();
    await page.getByRole('status').getByText('Saved.').first().waitFor();
    // The toast can show before the refreshed page does.
    await expect.poll(() => page.content()).toContain('without downtime.');
    await page.close();
  });

  it('keeps Approve off while a question needs the user, and on when ready', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_NEEDS_YOU_ID}`);
    const approve = page.getByRole('button', { name: 'Approve and open in extension' });
    expect(await approve.isDisabled()).toBe(true);
    await page.getByText('Answer the questions marked').waitFor();
    await page.goto(`${base}/review/${FIXTURE_APPLICATION_ID}`);
    const ready = page.getByRole('button', { name: 'Approve and open in extension' });
    expect(await ready.isDisabled()).toBe(false);
    await ready.click();
    await page.getByRole('status').getByText('Approved, ready to submit').first().waitFor();
    expect(await page.getByRole('button', { name: 'Approve and open in extension' }).count()).toBe(
      0,
    );
    await page.close();
  });

  it('skips an application with a confirmation', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_NEEDS_YOU_ID}`);
    await page.getByRole('button', { name: 'Skip', exact: true }).click();
    await page.getByRole('status').getByText('Skipped.').first().waitFor();
    await page.close();
  });

  it.each([
    // Width alone decides the copy: a phone agent at desktop width gets the desktop copy.
    ['phone width', { width: 390, height: 844 }, true],
    ['desktop width', { width: 1280, height: 800 }, false],
  ] as const)('once approved, at %s, says where to submit (T-732)', async (_n, viewport, phone) => {
    const context = await browser.newContext({
      viewport,
      ...(phone ? {} : { userAgent: PHONE_CONTEXT.userAgent }),
    });
    const page = await context.newPage();
    await page.goto(`${base}/review/${FIXTURE_APPLICATION_ID}`);
    // The fixture keeps its approval between tests, so approve only if no test has yet.
    const approve = page.getByRole('button', { name: 'Approve and open in extension' });
    if ((await approve.count()) > 0) await approve.click();
    await page.getByRole('status').getByText('Approved, ready to submit').first().waitFor();
    const handoff = page.getByText('Open Autopilot in Chrome on your computer to submit.');
    const extension = page.getByText('It will open in the extension for you to submit.');
    expect(await handoff.isVisible()).toBe(phone);
    expect(await extension.isVisible()).toBe(!phone);
    await context.close();
  });

  it('keeps Approve off until the first cover letter is approved', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_FIRST_COVER_ID}`);
    const approve = page.getByRole('button', { name: 'Approve and open in extension' });
    expect(await approve.isDisabled()).toBe(true);
    const results = await new AxeBuilder({ page: await settled(page) })
      .withTags(AXE_TAGS)
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.getByRole('button', { name: 'Approve this cover letter' }).click();
    await page.getByRole('status').getByText('Cover letter approved.').first().waitFor();
    // The toast shows before the refreshed page does.
    await expect.poll(() => approve.isDisabled()).toBe(false);
    await page.close();
  });

  it('shows the not-found page for an id that is not a uuid', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/not-an-id`);
    await page.getByText('Page not found', { exact: false }).first().waitFor();
    await page.close();
  });
});
