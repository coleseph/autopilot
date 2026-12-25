import { runtimeConfig } from '../config/runtime';
import { routeFor } from '../links';

/**
 * Every link the system hands the app, from a cold start or while it runs (T-915). The link is
 * checked against the table and replaced by the route it names, or by Today. The URL itself is
 * never logged, kept or shown.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  // The launcher opens the app with no path: that is the app's own start screen, not a link.
  if (path === '' || path === '/') return '/';
  let origin: string | null = null;
  try {
    origin = runtimeConfig().webOrigin;
  } catch {
    // A build with no web origin accepts only app-relative links.
  }
  return routeFor(path, origin);
}
