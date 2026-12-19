import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SUBMIT, VENDOR_LIST, fillBasics, startHarness, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

// DOM markers an adapter's challenge detector would look for. They mirror the real widgets.
const CAPTCHA_BADGE = {
  greenhouse: '.grecaptcha-badge',
  lever: '.h-captcha iframe[data-hcaptcha-widget-id]',
  ashby: '.grecaptcha-badge',
} as const;
const CAPTCHA_FRAME = {
  greenhouse: 'iframe[title="recaptcha challenge expires in two minutes"]',
  lever: 'iframe[title="Main content of the hCaptcha challenge"]',
  ashby: 'iframe[title="recaptcha challenge expires in two minutes"]',
} as const;

describe.each(VENDOR_LIST)('%s challenges', (vendor) => {
  it('captcha: badge is detectable before submit, submit is blocked and never accepted', async () => {
    h.server.store.clear();
    const { page, context } = await h.newPage();
    await page.goto(h.server.applyUrl(vendor, 'challenge-captcha'));
    expect(await page.locator(CAPTCHA_BADGE[vendor]).count()).toBeGreaterThan(0);
    await fillBasics(page, vendor);
    await page.click(SUBMIT);
    await page.locator(CAPTCHA_FRAME[vendor]).waitFor();
    expect(h.server.store.list().map((s) => s.outcome)).toEqual(['blocked_challenge']);
    await context.close();
  });

  it('email code: security code step appears after submit and is never accepted', async () => {
    h.server.store.clear();
    const { page, context } = await h.newPage();
    await page.goto(h.server.applyUrl(vendor, 'challenge-email-code'));
    expect(await page.locator('#security-code').count()).toBe(0);
    await fillBasics(page, vendor);
    await page.click(SUBMIT);
    await page.locator('#security-code').waitFor();
    expect(h.server.store.list().map((s) => s.outcome)).toEqual(['blocked_challenge']);
    await context.close();
  });

  it('login wall: password input replaces the form', async () => {
    const { page, context } = await h.newPage();
    await page.goto(h.server.applyUrl(vendor, 'challenge-login'));
    expect(await page.locator('input[type="password"]').count()).toBe(1);
    expect(await page.locator('form[data-fixture-form]').count()).toBe(0);
    await context.close();
  });

  it('?challenge= flag turns any variant into a challenge variant', async () => {
    const { page, context } = await h.newPage();
    await page.goto(`${h.server.applyUrl(vendor, 'minimal')}?challenge=captcha`);
    expect(await page.locator(CAPTCHA_BADGE[vendor]).count()).toBeGreaterThan(0);
    await page.goto(`${h.server.applyUrl(vendor, 'minimal')}?challenge=login`);
    expect(await page.locator('input[type="password"]').count()).toBe(1);
    await context.close();
  });

  it('the flag survives the form POST so the challenge still gates submission', async () => {
    h.server.store.clear();
    const { page, context } = await h.newPage();
    await page.goto(`${h.server.applyUrl(vendor, 'minimal')}?challenge=captcha`);
    await fillBasics(page, vendor);
    await page.click(SUBMIT);
    await page.locator(CAPTCHA_FRAME[vendor]).waitFor();
    expect(h.server.store.list()[0]?.challenge).toBe('captcha');
    await context.close();
  });
});
