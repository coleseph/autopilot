/**
 * The census's browser (T-958): a fresh, empty profile for every page, GET requests only, and a
 * `ReadOnlyPage` whose whole surface is `open`. There is no typing, no upload, no click and no way
 * to reach the page from outside: the snapshot is taken by the same in-page function the runner uses
 * and it records what each field is, never what is in it.
 *
 * What it never does with a bot check: it loads the vendor's own script as any visitor would, so the
 * badge or frame is there to be seen, and then reads the DOM. It does not call the vendor, wait for
 * a token or read one.
 */
import type { BrowserContext, Browser } from 'playwright';
import { captureDomSnapshot, type DomSnapshot } from '../../packages/ats-core/src/index.js';
import type { ReadOnlyPage } from './census.js';

/** The runner's in-page snapshot function, typed with no argument so Playwright runs it on the page. */
const capture: () => DomSnapshot = captureDomSnapshot;

/** Time given to a page's own scripts to draw a check after load. A fixed pause, never a wait on a token. */
export const SETTLE_MS = 1500;
export const PAGE_TIMEOUT_MS = 20_000;

export interface BlockedLog {
  /** Requests aborted because they were not a GET. */
  nonGet: number;
}

/**
 * Aborts every request that is not a GET, including a POST to the application endpoint. Installed on
 * the context before any page exists, so no script on the page can get one through.
 */
export async function blockNonGet(context: BrowserContext, log: BlockedLog): Promise<void> {
  await context.route('**/*', (route) => {
    if (route.request().method() === 'GET') return route.continue();
    log.nonGet += 1;
    return route.abort('blockedbyclient');
  });
}

export interface ReadOnlyBrowserOptions {
  readonly userAgent: string;
  readonly timeoutMs?: number;
  readonly settleMs?: number;
}

export function createReadOnlyPage(
  browser: Browser,
  options: ReadOnlyBrowserOptions,
  log: BlockedLog = { nonGet: 0 },
): ReadOnlyPage {
  return Object.freeze({
    async open(url: string): Promise<DomSnapshot | null> {
      // A new context is a new profile: no cookies, no storage, no sign-in, nothing carried over.
      const context = await browser.newContext({
        userAgent: options.userAgent,
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      try {
        await blockNonGet(context, log);
        const page = await context.newPage();
        const res = await page.goto(url, {
          waitUntil: 'load',
          timeout: options.timeoutMs ?? PAGE_TIMEOUT_MS,
        });
        if (res === null || res.status() >= 400) return null;
        await page.waitForTimeout(options.settleMs ?? SETTLE_MS);
        // Serialised into the page as it is (self-contained, no outer references), like the runner does.
        return await page.evaluate(capture);
      } finally {
        await context.close();
      }
    },
  });
}
