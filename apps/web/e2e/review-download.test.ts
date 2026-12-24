/**
 * Download resume (PDF/DOCX) on the review screen (T-704 part 2, web half). The fixture review
 * source stands in for the API: the first application renders, the needs-you one is the API's 409
 * render refusal and the first-cover one its 429 busy state.
 */
import AxeBuilder from '@axe-core/playwright';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { type ChildProcess } from 'node:child_process';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FIXTURE_APPLICATION_ID,
  FIXTURE_FIRST_COVER_ID,
  FIXTURE_NEEDS_YOU_ID,
} from '../src/review/fixture.js';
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

describe('download resume on the review screen (T-704 part 2)', () => {
  it.each([
    ['PDF', 'pdf'],
    ['DOCX', 'docx'],
  ])('the %s button saves the rendered file', async (label, ext) => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_APPLICATION_ID}`);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: `Download resume (${label})` }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(`resume.${ext}`);
    const path = await download.path();
    const bytes = await readFile(path);
    expect(bytes.toString()).toBe(`fixture ${ext} resume for ${FIXTURE_APPLICATION_ID}`);
    expect(createHash('sha256').update(bytes).digest('hex')).toHaveLength(64);
    await page
      .locator('main')
      .getByText(/is downloading as a/)
      .first()
      .waitFor();
    await page.close();
  });

  it('shows the 409 render refusal inline and saves nothing', async () => {
    const page = await (await browser.newContext()).newPage();
    let downloaded = false;
    page.on('download', () => {
      downloaded = true;
    });
    await page.goto(`${base}/review/${FIXTURE_NEEDS_YOU_ID}`);
    await page.getByRole('button', { name: 'Download resume (PDF)' }).click();
    await page
      .locator('main')
      .getByText(/could not be made into a file/)
      .first()
      .waitFor();
    expect(downloaded).toBe(false);
    await page.close();
  });

  it('shows the 429 busy state inline and saves nothing', async () => {
    const page = await (await browser.newContext()).newPage();
    let downloaded = false;
    page.on('download', () => {
      downloaded = true;
    });
    await page.goto(`${base}/review/${FIXTURE_FIRST_COVER_ID}`);
    await page.getByRole('button', { name: 'Download resume (DOCX)' }).click();
    await page
      .locator('main')
      .getByText(/Too many resume downloads/)
      .first()
      .waitFor();
    expect(downloaded).toBe(false);
    await page.close();
  });

  it('has no axe violations with the download controls', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_APPLICATION_ID}`);
    await page.getByRole('heading', { name: 'Download resume' }).waitFor();
    const results = await new AxeBuilder({ page: await settled(page) })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.close();
  });
});
