import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { startFixtureServer, type FixtureServer } from '../../src/server.js';
import type { Vendor } from '../../src/model.js';

export interface Harness {
  server: FixtureServer;
  browser: Browser;
  newPage(): Promise<{ page: Page; context: BrowserContext }>;
  close(): Promise<void>;
}

export async function startHarness(): Promise<Harness> {
  const server = await startFixtureServer();
  const browser = await chromium.launch();
  return {
    server,
    browser,
    async newPage() {
      const context = await browser.newContext();
      // Tests must never leave loopback: abort anything else.
      await context.route('**/*', (route) => {
        const u = new URL(route.request().url());
        return u.hostname === '127.0.0.1' || u.protocol === 'about:' || u.protocol === 'data:'
          ? route.continue()
          : route.abort();
      });
      return { page: await context.newPage(), context };
    },
    async close() {
      await browser.close();
      await server.close();
    },
  };
}

export const PDF = {
  name: 'cv.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4 fixture'),
};

/** Fills the identity and resume fields shared by every vendor. */
export async function fillBasics(page: Page, vendor: Vendor): Promise<void> {
  if (vendor === 'greenhouse') {
    await page.fill('#first_name', 'Ada');
    await page.fill('#last_name', 'Lovelace');
    await page.fill('#email', 'ada@example.com');
    await page.setInputFiles('#resume', PDF);
  } else if (vendor === 'lever') {
    await page.fill('input[name="name"]', 'Ada Lovelace');
    await page.fill('input[name="email"]', 'ada@example.com');
    await page.setInputFiles('input[name="resume"]', PDF);
  } else {
    await page.fill('input[name="_systemfield_name"]', 'Ada Lovelace');
    await page.fill('input[name="_systemfield_email"]', 'ada@example.com');
    await page.setInputFiles('input[name="_systemfield_resume"]', PDF);
  }
}

export const SUBMIT = 'button[type="submit"]';
export const VENDOR_LIST: Vendor[] = ['greenhouse', 'lever', 'ashby'];
