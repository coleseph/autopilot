/**
 * Chromium for the runner container (T-409 section 5). One fresh context per attempt, no
 * stealth, no fingerprint changes, the stock Chromium user agent. Outside prod the T-008 route
 * guard allows loopback fixtures only; in prod every request must be to the attempt's pinned
 * host (or a vendor asset host the container's egress proxy also allows), so a redirect or a
 * script cannot take the browser anywhere else even if the network layer failed open.
 */
import {
  checkVendorOfUrl,
  createPlaywrightDriver,
  installRouteGuard,
  type CheckVendor,
  type Deployment,
  type GuardLogger,
} from '@autopilot/ats-core';
import {
  AUTO_ASSET_DOMAINS,
  AUTO_EGRESS_DOMAINS,
  AUTO_VENDOR_EGRESS,
  normalizeHost,
  vendorForTarget,
} from '@autopilot/contracts/auto-egress';
import { chromium, type Browser } from 'playwright';
import type { OpenedPage } from './run.js';

/** Vendor and asset hosts a form page may load from (one source with the runner network allowlist). */
export const ASSET_SUFFIXES: readonly string[] = AUTO_EGRESS_DOMAINS;

/**
 * True when a prod request may go ahead: https to the target host, one of the target vendor's
 * exact hosts, or a shared asset domain. The same sets as the runner network's per-vendor pin
 * (CO-17), so the browser never asks for what the firewall would drop.
 */
export function prodRequestAllowed(rawUrl: string, targetHost: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:')
    return true;
  if (url.protocol !== 'https:') return false;
  const host = normalizeHost(url.hostname);
  if (host === undefined) return false;
  const vendor = vendorForTarget(targetHost);
  if (vendor === undefined) return false;
  if (AUTO_VENDOR_EGRESS[vendor].hosts.includes(host)) return true;
  return AUTO_ASSET_DOMAINS.some((s) => host === s || host.endsWith(`.${s}`));
}

export interface BrowserOpts {
  readonly deployment: Deployment;
  readonly logger?: GuardLogger;
  readonly executablePath?: string;
  /**
   * Defines `__name` in every page. tsx and some bundlers wrap named functions with it, and
   * Playwright serializes `page.evaluate` functions into the page, where it is missing. Dev tooling
   * only (the soak CLI); the container's bundle is built without name keeping and never sets this.
   */
  readonly serializationShim?: boolean;
}

export async function launchBrowser(opts: BrowserOpts): Promise<Browser> {
  return chromium.launch({
    headless: true,
    // CO-17: Fargate gives no unprivileged user namespaces, so Chromium's own sandbox cannot start.
    // The container is the boundary: read-only root, every capability dropped, uid 65532, no AWS
    // credentials, its own VPC (deploy/images/runner.Dockerfile, infra auto-runner.ts).
    chromiumSandbox: false,
    ...(opts.executablePath ? { executablePath: opts.executablePath } : {}),
  });
}

export function opener(browser: Browser, opts: BrowserOpts) {
  // The shim injects a global into the employer's page; prod promises stock Chromium.
  if (opts.serializationShim === true && opts.deployment.isProd)
    throw new Error('serializationShim is not allowed in prod');
  return async (url: string, targetHost: string): Promise<OpenedPage> => {
    const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
    // Every request to a known bot check that did not get through, whoever stopped it: our own
    // pin, the firewall or the network. The vendor's name only, never the address.
    const blocked = new Set<CheckVendor>();
    const note = (url: string): void => {
      const vendor = checkVendorOfUrl(url);
      if (vendor !== null) blocked.add(vendor);
    };
    context.on('requestfailed', (request) => {
      note(request.url());
    });
    if (opts.deployment.isProd) {
      await context.route('**/*', (route) => {
        const url = route.request().url();
        if (prodRequestAllowed(url, targetHost)) return route.continue();
        note(url);
        return route.abort();
      });
    } else {
      await installRouteGuard(context, opts.logger ? { logger: opts.logger } : {});
    }
    if (opts.serializationShim === true)
      await context.addInitScript(() => {
        (globalThis as { __name?: (f: unknown) => unknown }).__name ??= (f) => f;
      });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
    return {
      driver: createPlaywrightDriver(page),
      host: () => {
        try {
          return new URL(page.url()).host.toLowerCase();
        } catch {
          return null;
        }
      },
      blockedChecks: () => [...blocked],
      close: () => context.close(),
    };
  };
}
