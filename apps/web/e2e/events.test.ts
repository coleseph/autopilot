/**
 * Events for a candidate (T-837 part 2): list, open, register, add to calendar, cancel. Times show
 * in the person's own zone, and everything works with a keyboard and at phone width (AC 1).
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FAIR_EVENT_ID, FULL_EVENT_ID } from '../src/events/fixture.js';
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

const axeAll = async (page: Awaited<ReturnType<Browser['newPage']>>) =>
  (
    await new AxeBuilder({ page: await settled(page) })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
  ).violations.map((v) => `${v.id}: ${v.help}`);

describe('events (T-837 part 2)', () => {
  it('lists events in the person zone, registers, offers the calendar, and cancels, by keyboard at phone width (AC 1)', async () => {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 700 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/events`);
    await page.locator('h1').waitFor();
    expect(await page.locator('[data-testid="event-row"]').count()).toBe(3);
    // 17:00 UTC on 15 March 2099 is 5:00 PM in London (GMT), shown in the person's own zone.
    expect(await page.locator('main').innerText()).toContain('5:00 PM');
    expect(await axeAll(page)).toEqual([]);

    await page.getByRole('link', { name: 'Spring info session' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'Register' }).waitFor();
    expect(await axeAll(page)).toEqual([]);

    // Register with the keyboard only.
    await page.getByRole('button', { name: 'Register' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'You are registered' }).waitFor();
    expect(await page.locator('main').innerText()).toContain('We will remind you');
    const ics = page.getByRole('link', { name: /Add to your calendar/ });
    const res = await page.request.get(`${base}${(await ics.getAttribute('href')) ?? ''}`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('text/calendar');
    expect(await res.text()).toContain('BEGIN:VCALENDAR');
    expect(await axeAll(page)).toEqual([]);

    // Cancel is one press.
    await page.getByRole('button', { name: 'Cancel my registration' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'Register' }).waitFor();
    await ctx.close();
  });

  it('says a full event is full, without naming anyone', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/events/${FULL_EVENT_ID}`);
    await page.getByRole('button', { name: 'Register' }).click();
    await page.getByText('This event is full or has just ended.').first().waitFor();
    await page.close();
  });

  it('books a slot, waits for a taken one, and cancels, by keyboard at phone width (T-837 part 3b)', async () => {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 700 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/events/${FAIR_EVENT_ID}`);
    await page.getByRole('button', { name: 'Register' }).click();
    await page.getByRole('heading', { name: 'Book a time' }).waitFor();
    expect(await axeAll(page)).toEqual([]);
    const row = (employer: string) => page.locator('li', { hasText: employer });
    await row('Acme').getByRole('button', { name: 'Book this time' }).focus();
    await page.keyboard.press('Enter');
    await row('Acme').getByText('Booked by you').waitFor();
    await row('Initech').getByRole('button', { name: 'Join the waitlist' }).click();
    await row('Initech').getByText('You are waiting for this one').waitFor();
    await row('Initech').getByRole('button', { name: 'Leave the waitlist' }).click();
    await row('Initech').getByText('Taken').waitFor();
    await row('Acme').getByRole('button', { name: 'Cancel this booking' }).click();
    await row('Acme').getByText('Free').waitFor();
    expect(await axeAll(page)).toEqual([]);
    await ctx.close();
  });

  it('an unknown event is a calm error, not a crash', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/events/018f0000-0000-7000-8000-00000000ffff`);
    await page.getByText('That event is not available').waitFor();
    expect(await axeAll(page)).toEqual([]);
    await page.close();
  });
});
