import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDF, SUBMIT, VENDOR_LIST, fillBasics, startHarness, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

describe.each(VENDOR_LIST)('%s fixture', (vendor) => {
  it('renders every non-closed, non-login variant as a form', async () => {
    const { page, context } = await h.newPage();
    for (const v of h.server.variants[vendor]) {
      if (v.closed || v.challenge === 'login') continue;
      const res = await page.goto(h.server.applyUrl(vendor, v.id));
      expect(res?.status(), v.id).toBe(200);
      expect(await page.locator('form[data-fixture-form]').count(), v.id).toBe(1);
      const expected = v.fields.length;
      expect(await page.locator('[data-field]').count(), v.id).toBe(expected);
    }
    await context.close();
  });

  it('submits the minimal variant and records the real input names', async () => {
    h.server.store.clear();
    const { page, context } = await h.newPage();
    await page.goto(h.server.applyUrl(vendor, 'minimal'));
    await fillBasics(page, vendor);
    await page.click(SUBMIT);
    await page.waitForLoadState();
    expect(await page.content()).toMatch(
      /Thank you for applying|Application submitted|successfully submitted/,
    );
    const [s] = h.server.store.list({ vendor, variantId: 'minimal' });
    expect(s?.outcome).toBe('accepted');
    const names = Object.keys(s?.values ?? {});
    const expected = { greenhouse: 'first_name', lever: 'name', ashby: '_systemfield_name' }[
      vendor
    ];
    expect(names).toContain(expected);
    expect(Object.values(s?.files ?? {})[0]).toMatchObject({
      filename: 'cv.pdf',
      size: PDF.buffer.length,
    });
    await context.close();
  });

  it('shows inline client-side errors and does not submit invalid input', async () => {
    h.server.store.clear();
    const { page, context } = await h.newPage();
    await page.goto(h.server.applyUrl(vendor, 'validation'));
    await page.click(SUBMIT);
    expect(await page.locator('[data-error-for]:not([hidden])').count()).toBeGreaterThan(3);
    expect(await page.locator('[aria-invalid="true"]').count()).toBeGreaterThan(3);
    expect(h.server.store.list()).toHaveLength(0);
    await context.close();
  });

  it('re-renders server-side validation errors with 422 when the client check is bypassed', async () => {
    h.server.store.clear();
    const { page, context } = await h.newPage();
    await page.goto(h.server.applyUrl(vendor, 'minimal'));
    // form.submit() skips the submit event, so client-side validation is bypassed.
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST'),
      page.evaluate(() => {
        (document.querySelector('form') as HTMLFormElement).submit();
      }),
    ]);
    await page.locator('[data-error-for]:not([hidden])').first().waitFor();
    expect(h.server.store.list()[0]?.outcome).toBe('rejected_validation');
    await context.close();
  });

  it('walks the multi-page flow with Next and Back', async () => {
    h.server.store.clear();
    const { page, context } = await h.newPage();
    await page.goto(h.server.applyUrl(vendor, 'multi-page'));
    expect(await page.locator('[data-step]:visible').count()).toBe(1);
    await page.click('[data-step-next]:visible'); // blocked by required fields
    expect(await page.locator('[data-step="0"]:visible').count()).toBe(1);
    await fillBasics(page, vendor);
    await page.click('[data-step-next]:visible');
    await page.locator('[data-step="1"]:visible').waitFor();
    await page.click('[data-step-prev]:visible');
    await page.locator('[data-step="0"]:visible').waitFor();
    await page.click('[data-step-next]:visible');
    await page.locator('[data-field="authorized_us"] input[type=radio]').first().check();
    await page.locator('[data-field="needs_sponsorship"] input[type=radio]').nth(1).check();
    await page.click('[data-step-next]:visible');
    await page.locator('textarea:visible').fill('Because.');
    await page.locator('[data-field="gdpr_processing"] input').check();
    await page.click(SUBMIT);
    await page.waitForLoadState();
    expect(h.server.store.list()[0]?.outcome).toBe('accepted');
    await context.close();
  });

  it('fills custom questions of every type', async () => {
    h.server.store.clear();
    const { page, context } = await h.newPage();
    await page.goto(h.server.applyUrl(vendor, 'custom-all-types'));
    await fillBasics(page, vendor);
    await page.fill('[data-field="q_why"] textarea', 'Mission.');
    await page.fill('[data-field="q_years"] input', '7');
    await page.fill('[data-field="q_start"] input', '2026-03-01');
    await page.fill('[data-field="q_portfolio"] input', 'https://example.com');
    await page.selectOption('[data-field="q_source"] select', 'Referral');
    await page.locator('[data-field="q_stack"] input').nth(0).check();
    await page.locator('[data-field="q_stack"] input').nth(2).check();
    await page.locator('[data-field="q_remote"] input').nth(1).check();
    await page.locator('[data-field="q_relocate"] input').check();
    await page.click(SUBMIT);
    await page.waitForLoadState();
    const s = h.server.store.list()[0];
    expect(s?.outcome).toBe('accepted');
    const stack = Object.entries(s?.values ?? {}).find(([, v]) => Array.isArray(v));
    expect(stack?.[1]).toEqual(['TypeScript', 'Go']);
    await context.close();
  });

  it('flags the closed posting with a 404', async () => {
    const { page, context } = await h.newPage();
    const res = await page.goto(h.server.applyUrl(vendor, 'job-closed'));
    expect(res?.status()).toBe(404);
    expect(await page.locator('form[data-fixture-form]').count()).toBe(0);
    await context.close();
  });
});
