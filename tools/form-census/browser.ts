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
import { captureDomSnapshot, type DomSnapshot } from '../../packages/ats-core/src/dom/snapshot.js';
import type { CensusPolicy, CensusSystem, ReadOnlyPage } from './census.js';
import { readingRefuses } from './reading.js';

/** The runner's in-page snapshot function, typed with no argument so Playwright runs it on the page. */
const capture: () => DomSnapshot = captureDomSnapshot;

/** Time given to a page's own scripts to draw a check after load. A fixed pause, never a wait on a token. */
export const SETTLE_MS = 1500;
export const PAGE_TIMEOUT_MS = 20_000;

export interface BlockedLog {
  /** Requests aborted because they were not a GET. */
  nonGet: number;
  /** Navigations of the page itself aborted because they left the system's own domains. */
  offSystem: number;
}

/**
 * Aborts every request that is not a GET, including a POST to the application endpoint. Installed on
 * the context before any page exists, so no script on the page can get one through.
 *
 * With a `stay` check it also aborts any navigation of the page itself (the main frame, every
 * redirect hop) that fails it, so a redirect can never take the browser to another site. Subresources
 * and frames still load from anywhere: the vendor's own check scripts live on other hosts.
 */
export async function blockNonGet(
  context: BrowserContext,
  log: BlockedLog,
  stay?: (url: URL) => boolean,
): Promise<void> {
  await context.route('**/*', async (route) => {
    const request = route.request();
    if (request.method() !== 'GET') {
      log.nonGet += 1;
      return route.abort('blockedbyclient');
    }
    const ownNavigation = request.isNavigationRequest() && request.frame().parentFrame() === null;
    if (stay === undefined || !ownNavigation) return route.continue();
    if (!stay(new URL(request.url()))) {
      log.offSystem += 1;
      return route.abort('blockedbyclient');
    }
    // The browser follows a redirect without asking again, so the hop is read here instead: fetch
    // without following it, refuse a Location that leaves the system, and hand the browser the
    // redirect itself (its next hop comes back through this handler).
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: PAGE_TIMEOUT_MS });
      const location = response.headers()['location'];
      if (response.status() >= 300 && response.status() < 400 && location !== undefined) {
        let next: URL | null = null;
        try {
          next = new URL(location, request.url());
        } catch {
          next = null;
        }
        if (next === null || !stay(next)) {
          log.offSystem += 1;
          await route.abort('blockedbyclient');
          return;
        }
      }
      await route.fulfill({ response });
    } catch {
      await route.abort('failed');
    }
  });
}

export interface ReadOnlyBrowserOptions {
  readonly userAgent: string;
  readonly policy: CensusPolicy;
  readonly timeoutMs?: number;
  readonly settleMs?: number;
}

export function createReadOnlyPage(
  browser: Browser,
  options: ReadOnlyBrowserOptions,
  log: BlockedLog = { nonGet: 0, offSystem: 0 },
): ReadOnlyPage {
  return Object.freeze({
    async open(url: string, system: CensusSystem): Promise<DomSnapshot | null> {
      // A new context is a new profile: no cookies, no storage, no sign-in, nothing carried over.
      const context = await browser.newContext({
        userAgent: options.userAgent,
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      try {
        // Every hop, redirects included: a reading note that is not `read` stops it before the policy.
        await blockNonGet(
          context,
          log,
          (u) => readingRefuses(u.hostname) === null && options.policy.allows(system, u),
        );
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
