import { NAV_SECTIONS, mobileHref } from '@autopilot/app-client/nav';

/** Every route the shell opens, from the shared section list (T-912 D12). Nothing else is a route. */
export const ROUTE_TABLE: readonly string[] = [
  ...NAV_SECTIONS.map((s) => mobileHref(s.slug)),
  '/more',
];

export const HOME = '/today';

/**
 * Where an in-app push may go. A path that is not in the table lands on Today, and the path is never
 * kept or shown, so a bad link cannot reach the screen as text. Links that arrive from email or the
 * web are T-915's: they are parsed and checked there before they reach this function.
 */
export function safeRoute(path: string): string {
  return ROUTE_TABLE.includes(path) ? path : HOME;
}
