/**
 * T-957 AC 2 on the files that ship: the built content script of every build that is not for
 * production refuses to press on a real host, even with a forged `go`. The page only claims to be
 * boards.greenhouse.io: this browser resolves no name at all, and the test answers every request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildExtension } from '../scripts/build.js';

const REAL = 'https://boards.greenhouse.io/fixtureco/jobs/1';
let browser: Browser;
let fixtures: FixtureServer;
let form = '';
const dirs: string[] = [];

beforeAll(async () => {
  fixtures = await startFixtureServer();
  // The plain form with every field filled in, so that nothing on the page itself stops a press.
  form = await (await fetch(fixtures.applyUrl('greenhouse', 'minimal'))).text();
  browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'],
  });
});
afterAll(async () => {
  await browser.close();
  await fixtures.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Loads the built content script on a page and hands it a `go` the server never gave. */
async function forgedGo(script: string, url: string) {
  const page = await browser.newPage();
  const posts: string[] = [];
  await page.route('**/*', (route) => {
    const r = route.request();
    if (r.method() === 'POST') posts.push(r.url());
    return route.fulfill({ contentType: 'text/html', body: r.method() === 'POST' ? 'ok' : form });
  });
  await page.addInitScript(() => {
    const g = globalThis as unknown as { listeners: unknown[]; chrome: object };
    g.listeners = [];
    const onMessage = { addListener: (cb: unknown) => g.listeners.push(cb) };
    const runtime = { id: 'ext', onMessage, sendMessage: () => Promise.resolve({ fill: false }) };
    Object.defineProperty(g, 'chrome', { value: { runtime } });
  });
  await page.goto(url);
  await page.evaluate(() => {
    for (const i of document.querySelectorAll<HTMLInputElement>('form input')) {
      i.removeAttribute('required');
      i.closest('[data-required]')?.removeAttribute('data-required');
      if (i.type === 'file') i.closest('[data-field]')?.remove();
      else if (i.type !== 'hidden') i.value = i.type === 'email' ? 'a@example.com' : 'x';
    }
    document.querySelector('form')?.addEventListener('click', (e) => {
      if (e.target instanceof HTMLButtonElement) document.title = 'pressed';
    });
  });
  await page.addScriptTag({ path: script, type: 'module' });
  await page.waitForFunction(() => (globalThis as { listeners?: unknown[] }).listeners?.length);
  const say = (msg: object) =>
    page.evaluate(
      (m) =>
        new Promise<unknown>((resolve) => {
          const { listeners } = globalThis as unknown as {
            listeners: ((m: object, s: object, r: (v: unknown) => void) => unknown)[];
          };
          for (const l of listeners) l(m, { id: 'ext' }, resolve);
        }),
      msg,
    );
  // The page has told what it shows, so that only the host can stop the press.
  expect(await say({ type: 'send.page' })).toMatchObject({ url, issueKinds: [] });
  const answer = say({ type: 'send.click', url, checkClass: 'none' }).catch(
    () => 'the page went away',
  );
  const said = await Promise.race([answer, page.waitForEvent('framenavigated').then(() => 'left')]);
  await page.close();
  return { said, posts: posts.length };
}

describe('the built files (T-957 D8)', () => {
  it.each(['dev', 'test', 'staging'] as const)(
    'T-957 AC 2: a %s build presses on a fixture and never on a real host',
    async (target) => {
      const dir = mkdtempSync(join(tmpdir(), `ext-${target}-`));
      dirs.push(dir);
      await buildExtension({
        target,
        apiOrigin: 'https://api.autopilot.example',
        appOrigin: 'https://app.autopilot.example',
        filesOrigin: 'https://files.autopilot.example',
        version: '1.0.0',
        outDir: dir,
      });
      const script = join(dir, 'content', 'greenhouse.js');
      expect(await forgedGo(script, REAL)).toEqual({ said: { clicked: false }, posts: 0 });
      // The same page on loopback is pressed, so it is the host that stopped the first one.
      const there = await forgedGo(script, 'http://127.0.0.1:9/greenhouse/fixtureco/jobs/1');
      expect(there.posts).toBe(1);
    },
  );
});
