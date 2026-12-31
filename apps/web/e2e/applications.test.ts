/**
 * The applications pipeline: board, table, detail (T-505).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APPLICATION_STATES } from '@autopilot/contracts';
import { FIXTURE_PIPELINE } from '../src/pipeline/fixture.js';
import { PIPELINE_COLUMNS, STATE_LABEL } from '../src/pipeline/view.js';
import { horizontalOverflow, PHONE_CONTEXT, tapTargetViolations } from './phone-checks.js';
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

describe('applications pipeline (T-505)', () => {
  const axe = async (page: Awaited<ReturnType<Browser['newPage']>>) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('board shows every state of the state machine and has no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/applications`);
    await page.locator('h1').waitFor();
    const text = await page.locator('main').innerText();
    for (const label of Object.values(STATE_LABEL)) expect(text, label).toContain(label);
    expect(await page.locator('.ap-board__column h2').count()).toBe(PIPELINE_COLUMNS.length);
    expect(await axe(page)).toEqual([]);
    await page.close();
  });

  it('table view sorts and filters, and has no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/applications?view=table&sort=strength&profile=Backend`);
    await page.locator('table').waitFor();
    const rows = await page.locator('tbody tr').count();
    expect(rows).toBeGreaterThan(0);
    expect(rows).toBeLessThan(APPLICATION_STATES.length);
    expect(await page.locator('tbody tr td:nth-child(3)').allInnerTexts()).toEqual(
      Array(rows).fill('Backend'),
    );
    expect(await axe(page)).toEqual([]);
    await page.close();
  });

  it('lists ready applications first under "Ready to submit on your computer" at 390 px (T-732)', async () => {
    const context = await browser.newContext({ ...PHONE_CONTEXT });
    const page = await context.newPage();
    await page.goto(`${base}/applications`);
    const heading = page.getByRole('heading', { name: 'Ready to submit on your computer' });
    await heading.waitFor();
    const approved = FIXTURE_PIPELINE.find((a) => a.state === 'approved');
    const link = page
      .locator('section[aria-labelledby="ready"]')
      .getByRole('link', { name: `${approved?.title ?? ''}, ${approved?.company ?? ''}` });
    expect(await link.getAttribute('href')).toBe(`/applications/${approved?.id ?? ''}`);
    // The section comes before the board.
    const order = await page.evaluate(() => {
      const ready = document.querySelector('section[aria-labelledby="ready"]');
      const board = document.querySelector('.ap-board');
      return ready !== null && board !== null
        ? ready.compareDocumentPosition(board) & Node.DOCUMENT_POSITION_FOLLOWING
        : 0;
    });
    expect(order).not.toBe(0);
    expect(await page.locator('section[aria-labelledby="ready"]').getByRole('button').count()).toBe(
      0,
    );
    expect(await tapTargetViolations(page)).toEqual([]);
    expect(await horizontalOverflow(page)).toBe(0);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('an application page shows timeline, linked emails and strength; a bad id shows not found', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/applications/${FIXTURE_PIPELINE[0]?.id ?? ''}`);
    await page.locator('h1').waitFor();
    for (const h of ['Strength', 'Timeline', 'Linked emails'])
      expect(await page.getByRole('heading', { name: h }).count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    // The shell streams (loading.tsx), so the status is already sent: the not-found page shows.
    await page.goto(`${base}/applications/not-a-uuid`);
    await page.locator('h1, h2').first().waitFor();
    expect(await page.locator('main').innerText()).toContain('Page not found');
    await page.close();
  });

  it('an application sent in the app shows what was shared and can be taken back (T-969)', async () => {
    const page = await (await browser.newContext()).newPage();
    const sent = FIXTURE_PIPELINE.find((a) => a.hasReceipt);
    await page.goto(`${base}/applications/${sent?.id ?? ''}`);
    const receipt = page.locator('section[aria-labelledby="receipt"]');
    await receipt.getByText('The company opened it on 2026-12-20, 2026-12-21.').waitFor();
    expect(await receipt.getByRole('listitem').allInnerTexts()).toContain('resume.pdf');
    await receipt.locator('summary').click();
    await receipt
      .getByText('A copy they already downloaded is theirs.', { exact: false })
      .waitFor();
    expect(await axe(page)).toEqual([]);
    await receipt.getByRole('button', { name: 'Withdraw application' }).click();
    await receipt.getByText('You took it back on 2026-12-31.', { exact: false }).waitFor();
    expect(await receipt.getByRole('button').count()).toBe(0);
    await page.close();
  });
});
