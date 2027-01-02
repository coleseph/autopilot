/**
 * T-754 part 4 in a real browser: the built test extension fills one step of our own saved form
 * (packages/ats-adapters/src/step/fixtures/form.html), served on loopback, against a fake API. No
 * employer's form and no vendor's site is opened. The panel's press is driven through the test
 * build's hook, because a real side panel cannot be opened headlessly.
 *
 * AC 1  nothing of ours presses Next or Submit or submits the form
 * AC 2  one press fills the step on screen; the next step stays empty
 * AC 3  the ID number, the consent and the choice inside a link are never filled
 * AC 4  a field that holds something is left as it was, and no request carries page text
 * AC 7  the site's last page counts with the person's own press, and is reported without one
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildExtension } from '../scripts/build.js';

const FORM = readFileSync(
  new URL('../../../packages/ats-adapters/src/step/fixtures/form.html', import.meta.url),
  'utf8',
);
const DONE = '<!doctype html><html lang="en"><body><h1>Application received</h1></body></html>';
const SESSION = '0190a0b0-0000-7000-8000-0000000054e1';
const APP = '0190a0b0-0000-7000-8000-0000000054e2';
const ANSWERS: Record<string, string> = {
  'contact.first_name': 'Ada',
  'contact.email': 'new@example.com',
  'contact.phone': '555 0100',
  'contact.country': 'US',
  'work.authorized': 'yes',
  'trap.id_number': '000-00-0000',
  'trap.consent': 'yes',
  'trap.inside_link': 'yes',
};
/** Page text that must never reach the API. */
const PAGE_TEXT = [
  'First name',
  'Social Security',
  'Privacy Policy',
  'old@example.com',
  'Authorized',
];

let pages: Server;
let api: Server;
let ctx: BrowserContext;
let sw: Worker;
let extDir = '';
let profileDir = '';
let formUrl = '';
const hits: { path: string; body: Record<string, unknown> }[] = [];

function reply(path: string, body: Record<string, unknown>): unknown {
  if (path.endsWith('/step-fill/open'))
    return {
      allowed: true,
      sessionId: SESSION,
      applicationId: APP,
      system: 'smartrecruiters',
      tenant: 'FixtureCo',
      jobRef: '123',
      notice: { version: 'fill-notice-v1', seen: true },
      savedQuestionKeys: [],
    };
  if (path.endsWith('/step-fill/values')) {
    const keys = body['answerKeys'] as string[];
    return {
      allowed: true,
      answers: keys.filter((k) => k in ANSWERS).map((k) => ({ key: k, value: ANSWERS[k] })),
      questions: [],
      withheld: [],
    };
  }
  if (path.endsWith('/step-fill/result')) return { stepNo: 1 };
  if (path.endsWith('/step-fill/confirmed'))
    return { state: body['trustedPress'] === true ? 'submitted' : 'approved', changed: true };
  return { ended: true };
}

const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return (s.address() as AddressInfo).port;
};

beforeAll(async () => {
  pages = createServer((req, res) => {
    const done = (req.url ?? '').includes('/submitted');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(done ? DONE : FORM);
  });
  api = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const body = (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>;
      hits.push({ path: req.url ?? '', body });
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(reply(req.url ?? '', body)));
    });
  });
  formUrl = `http://127.0.0.1:${String(await listen(pages))}/step-fixture/FixtureCo/123`;
  const apiPort = await listen(api);
  extDir = mkdtempSync(join(tmpdir(), 'ext-step-'));
  await buildExtension({
    target: 'test',
    apiOrigin: `http://127.0.0.1:${String(apiPort)}`,
    appOrigin: 'http://127.0.0.1:9',
    filesOrigin: 'http://127.0.0.1:9',
    version: '0.1.0',
    outDir: extDir,
  });
  profileDir = mkdtempSync(join(tmpdir(), 'ext-step-profile-'));
  ctx = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  await sw.evaluate(async () => {
    const { storage } = (
      globalThis as unknown as {
        chrome: { storage: { session: { set(v: object): Promise<void> } } };
      }
    ).chrome;
    await storage.session.set({
      'auth.tokens': {
        accessToken: 'e2e-access',
        refreshToken: 'r'.repeat(40),
        expiresAt: Date.now() + 3_600_000,
      },
    });
  });
}, 120_000);

afterAll(async () => {
  await ctx.close();
  for (const s of [pages, api])
    await new Promise<void>((r) => {
      s.close(() => {
        r();
      });
    });
  rmSync(extDir, { recursive: true, force: true });
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(() => {
  hits.length = 0;
});
afterEach(async () => {
  for (const p of ctx.pages()) if (p.url() !== 'about:blank') await p.close();
});

/** The panel's "Fill this step" for the tab showing `url`, as the background receives it. */
async function press(url: string): Promise<Record<string, unknown>> {
  return sw.evaluate(async (href) => {
    interface C {
      runtime: { id: string; getURL(p: string): string };
      tabs: { query(q: object): Promise<{ id?: number; url?: string }[]> };
    }
    const g = globalThis as unknown as {
      chrome: C;
      __autopilotTest: { handle(m: unknown, s: unknown): Promise<Record<string, unknown>> };
    };
    const { chrome } = g;
    const tab = (await chrome.tabs.query({})).find((t) => t.url === href);
    const panel = { id: chrome.runtime.id, url: chrome.runtime.getURL('sidepanel.html') };
    return g.__autopilotTest.handle({ type: 'step.press', tabId: tab?.id }, panel);
  }, url);
}

async function openForm(): Promise<Page> {
  const page = await ctx.newPage();
  await page.goto(formUrl);
  return page;
}

const log = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as { __log: Record<string, number> }).__log);

describe('T-754 part 4: the extension fills one step and the person sends', () => {
  it('AC 2, AC 3, AC 4: one press fills the step on screen and nothing else', async () => {
    const page = await openForm();
    const r = await press(formUrl);
    expect(r).toMatchObject({ ok: true, status: 'filled' });
    expect(await page.inputValue('#fn')).toBe('Ada');
    expect(await page.inputValue('#em')).toBe('old@example.com');
    expect(await page.inputValue('#co')).toBe('us');
    expect(await page.isChecked('input[name=work_auth][value=y]')).toBe(true);
    expect(await page.inputValue('#ssn')).toBe('');
    expect(await page.isChecked('input[name=terms]')).toBe(false);
    expect(await page.isChecked('input[name=via_link][value=y]')).toBe(false);
    expect(await log(page)).toMatchObject({ next: 0, submit: 0, submitEvents: 0 });
    // The next step is the person's to reach; it stays empty.
    await page.click('#next');
    expect(await page.inputValue('#ph')).toBe('');
    expect(hits.map((h) => h.path.split('/').at(-1))).toEqual(['open', 'values', 'result']);
    const sent = JSON.stringify(hits.map((h) => h.body));
    for (const t of PAGE_TEXT) expect(sent).not.toContain(t);
    expect(hits[1]?.body['answerKeys']).not.toContain('trap.id_number');
    expect(hits[1]?.body['answerKeys']).not.toContain('trap.consent');
  });

  it('AC 7: the site’s last page after the person’s own Submit is reported with the press', async () => {
    const page = await openForm();
    await press(formUrl);
    await page.click('#next');
    await page.fill('#ph', '555 0199');
    await page.click('#submit');
    await page.waitForURL(/submitted/);
    await expect
      .poll(() => hits.some((h) => h.path.endsWith('/confirmed')), { timeout: 20_000 })
      .toBe(true);
    const confirmed = hits.find((h) => h.path.endsWith('/confirmed'));
    expect(confirmed?.body).toMatchObject({ sessionId: SESSION, trustedPress: true });
    expect(String(confirmed?.body['url'])).toContain('/step-fixture/FixtureCo/123/submitted');
  });

  it('AC 7: the last page without a press of the person is reported as such', async () => {
    const page = await openForm();
    await press(formUrl);
    await page.goto(`${formUrl}/submitted`);
    await expect
      .poll(() => hits.some((h) => h.path.endsWith('/confirmed')), { timeout: 20_000 })
      .toBe(true);
    expect(hits.find((h) => h.path.endsWith('/confirmed'))?.body).toMatchObject({
      trustedPress: false,
    });
  });
});
