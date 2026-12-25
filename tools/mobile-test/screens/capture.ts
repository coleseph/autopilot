/**
 * Photographs one page at one viewport and colour scheme (T-908 L3). Every request that is not to
 * a loopback origin is aborted and recorded, and the capture throws if any was made, so a screen
 * that reaches outside fails the run (AC 3) even when it swallows the error.
 */
import type { Browser } from 'playwright';

export class EgressError extends Error {
  constructor(readonly hosts: readonly string[]) {
    super(`page reached a host other than loopback: ${[...new Set(hosts)].join(', ')}`);
    this.name = 'EgressError';
  }
}

export function isLoopbackUrl(raw: string): boolean {
  if (raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('about:')) return true;
  try {
    const host = new URL(raw).hostname.replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
  } catch {
    return false;
  }
}

/** The host to report; a URL that will not parse is reported whole, never dropped. */
function hostnameOrUrl(raw: string): string {
  try {
    return new URL(raw).hostname;
  } catch {
    return raw;
  }
}

export interface Shot {
  readonly url: string;
  /** The `data-testid` the screen renders once its data has loaded. */
  readonly ready: string;
  readonly width: number;
  readonly height: number;
  readonly scheme: 'light' | 'dark';
  readonly file: string;
}

export async function capture(browser: Browser, shot: Shot): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: shot.width, height: shot.height },
    deviceScaleFactor: 3,
    colorScheme: shot.scheme,
    reducedMotion: 'reduce',
  });
  const refused: string[] = [];
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (isLoopbackUrl(url)) await route.continue();
    else {
      refused.push(hostnameOrUrl(url));
      await route.abort('blockedbyclient');
    }
  });
  try {
    const page = await context.newPage();
    await page.goto(shot.url);
    await page.getByTestId(shot.ready).waitFor({ state: 'visible' });
    await page.screenshot({ path: shot.file });
  } finally {
    await context.close();
  }
  if (refused.length > 0) throw new EgressError(refused);
}
