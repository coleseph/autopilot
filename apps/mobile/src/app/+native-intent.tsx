import { runtimeConfig } from '../config/runtime';
import { routeFor } from '../links';

/**
 * The launcher opens the app with no path, or with the app's own scheme and nothing after it
 * (`<app id>://`). A custom-scheme link that names a path is not a start: it is refused like any
 * other link (the app claims no custom-scheme paths).
 */
function isLauncherStart(path: string): boolean {
  if (path === '' || path === '/') return true;
  const m = /^([a-z][a-z0-9+.-]*):\/*$/iu.exec(path);
  return m !== null && m[1] !== undefined && !/^https?$/iu.test(m[1]);
}

/**
 * Every link the system hands the app, from a cold start or while it runs (T-915). The link is
 * checked against the table and replaced by the route it names, or by Today. The URL itself is
 * never logged, kept or shown.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  // The launcher opens the app with no path: that is the app's own start screen, not a link.
  if (isLauncherStart(path)) return '/';
  let origin: string | null = null;
  try {
    origin = runtimeConfig().webOrigin;
  } catch {
    // A build with no web origin accepts only app-relative links.
  }
  return routeFor(path, origin);
}
