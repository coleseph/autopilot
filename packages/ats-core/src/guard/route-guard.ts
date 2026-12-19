/**
 * Playwright route interception (T-008): in tests and every non-prod browser
 * context, only loopback fixture hosts (plus inline data/blob/about URLs) load.
 * Everything else is aborted and logged. Structural types keep Playwright out
 * of this package's dependencies; a Playwright BrowserContext or Page fits.
 */
import { isFixtureHost, normalizedHost } from './hosts.js';
import { consoleGuardLogger, type GuardLogger } from './log.js';

export interface GuardedRequest {
  url(): string;
  method(): string;
}

export interface GuardedRoute {
  request(): GuardedRequest;
  abort(errorCode?: string): Promise<void>;
  continue(): Promise<void>;
}

export interface Routable {
  route(url: string, handler: (route: GuardedRoute) => Promise<void>): Promise<unknown>;
}

export interface RouteGuardOptions {
  readonly logger?: GuardLogger;
  readonly traceId?: string;
}

const INLINE_SCHEMES = new Set(['data:', 'blob:', 'about:']);

export function isAllowedBrowserTarget(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (INLINE_SCHEMES.has(url.protocol)) return true;
  return (
    (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'ws:') &&
    isFixtureHost(url)
  );
}

/** Install on a BrowserContext before any page navigates. */
export async function installRouteGuard(
  target: Routable,
  options: RouteGuardOptions = {},
): Promise<void> {
  const logger = options.logger ?? consoleGuardLogger;
  await target.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();
    if (isAllowedBrowserTarget(url)) {
      await route.continue();
      return;
    }
    const host = normalizedHost(url);
    logger.warn('route_guard.blocked', {
      traceId: options.traceId,
      host,
      method: request.method(),
    });
    await route.abort('blockedbyclient');
  });
}
