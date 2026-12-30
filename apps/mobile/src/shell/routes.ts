import { MOBILE_SCREENS } from '@autopilot/contracts';
import { isApplicationId } from '@autopilot/app-client/applications';
import { NAV_SECTIONS, mobileHref } from '@autopilot/app-client/nav';

/** Every route the shell opens, from the shared section list (T-912 D12). Nothing else is a route. */
export const ROUTE_TABLE: readonly string[] = [
  ...NAV_SECTIONS.map((s) => mobileHref(s.slug)),
  '/more',
];

export const HOME = '/today';

/**
 * Screens that take an application id (T-918, T-919), as path templates from MOBILE_SCREENS: a
 * screen that is not built has no route file, so it is not listed and its path is refused.
 */
const APPLICATION_ROUTES: readonly (readonly string[])[] = MOBILE_SCREENS.filter((s) =>
  s.split('/').includes('[applicationId]'),
).map((s) => s.split('/'));

function isApplicationRoute(path: string): boolean {
  const parts = path.split('/');
  if (parts.shift() !== '') return false;
  return APPLICATION_ROUTES.some(
    (t) =>
      t.length === parts.length &&
      t.every((seg, i) =>
        seg === '[applicationId]' ? isApplicationId(parts[i]) : seg === parts[i],
      ),
  );
}

/**
 * Where an in-app push may go. A path that is not in the table, or is not an application screen
 * with a well-formed id, lands on Today, and the path is never kept or shown, so a bad link cannot
 * reach the screen as text. Links that arrive from email or the web are T-915's: they are parsed
 * and checked there before they reach this function.
 */
export function safeRoute(path: string): string {
  return ROUTE_TABLE.includes(path) || isApplicationRoute(path) ? path : HOME;
}
