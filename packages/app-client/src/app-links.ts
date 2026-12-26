/**
 * The web paths the phone app claims with the operating system (T-915 part 2). One list, read by
 * the web's association files (iOS and Android) and by the app's Android intent filters, and
 * checked against the app's link table by a test there, so the three cannot drift.
 *
 * A `*` stands for one path segment (an id, which the app re-checks as a UUID). The root `/` is
 * deliberately not claimed: it is the public site, and opening the app for every visit to it would
 * take the browser away from people who only want the site.
 */
export const APP_LINK_PATHS: readonly string[] = [
  '/today',
  '/jobs',
  '/applications',
  '/applications/*',
  '/review/*',
  '/interviews',
  '/interviews/*/prep',
  '/inbox',
  '/profiles',
  '/answers',
  '/experience',
  '/agents',
  '/insights',
  '/settings',
  '/settings/privacy',
  '/settings/security',
  '/settings/billing',
  '/settings/notifications',
];

/**
 * Paths that must stay in the browser even if a broader rule were added later: unsubscribe and
 * opt-out (their token is the credential), the hand-off pages, and sign-in. The two return links
 * under /m/ are claimed separately, ahead of this list.
 */
export const APP_LINK_EXCLUDES: readonly string[] = [
  '/u/*',
  '/optout*',
  '/m/*',
  '/auth*',
  '/login*',
];

/** An Android intent-filter `data` entry for a claimed path: exact, or an Android pattern (`.*`, which also matches `/`; the app re-checks every id). */
export function androidPathData(
  p: string,
): { readonly path: string } | { readonly pathPattern: string } {
  return p.includes('*') ? { pathPattern: p.replaceAll('*', '.*') } : { path: p };
}
