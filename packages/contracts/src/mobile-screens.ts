/**
 * The phone app's screen ids (T-936 section 3): one per expo-router route file under
 * apps/mobile/src/app, named by its path without the extension (`index`, `settings/devices`).
 * `none` is a crash or a slow render before any screen has mounted. A route file without an id
 * here fails mobile-screens.test.ts, so a new screen cannot ship unnamed.
 */
export const MOBILE_SCREENS = [
  'none',
  'index',
  // T-912 tabs
  '(tabs)/today/index',
  '(tabs)/jobs/index',
  '(tabs)/applications/index',
  '(tabs)/interviews/index',
  'interviews/[itemId]/prep',
  // T-928
  'interviews/practice/index',
  'interviews/practice/[sessionId]',
  '(tabs)/more/index',
  '(tabs)/more/agents/index',
  '(tabs)/more/agents/contacts',
  '(tabs)/more/answers/index',
  '(tabs)/more/answers/selfid',
  '(tabs)/more/answers/voice',
  '(tabs)/more/experience/index',
  '(tabs)/more/inbox/index',
  '(tabs)/more/insights/index',
  '(tabs)/more/profiles/index',
  '(tabs)/more/profiles/[profileId]/index',
  '(tabs)/more/profiles/[profileId]/preferences',
  '(tabs)/more/profiles/[profileId]/answers',
  '(tabs)/more/settings/index',
  // T-918
  'applications/[applicationId]',
  // T-920
  'applications/[applicationId]/copy',
  'applications/[applicationId]/copy/[fieldId]',
  // T-931 settings pages
  '(tabs)/more/settings/security',
  '(tabs)/more/settings/support',
  // T-932
  '(tabs)/more/settings/data',
  // T-933
  '(tabs)/more/settings/billing',
  // T-955
  '(tabs)/more/settings/sending',
  // T-935
  '(tabs)/more/settings/notifications',
  // T-924
  '(tabs)/more/settings/privacy',
  // T-998
  '(tabs)/more/settings/employer',
  // T-975 part 4b
  '(tabs)/more/settings/visibility',
  // T-919
  'review/[applicationId]',
] as const;
export type MobileScreen = (typeof MOBILE_SCREENS)[number];

/**
 * A screen id as a metric attribute value, which allows only `[A-Za-z0-9_.]`: route groups like
 * `(tabs)/` are dropped, a trailing `/index` too, a `[param]` keeps its name, and `/` becomes `.`
 * (`(tabs)/more/agents/index` is `more.agents`, `applications/[applicationId]` is
 * `applications.applicationId`). Logs keep the full id.
 */
export function screenMetricKey(id: MobileScreen): string {
  return id
    .replace(/\([a-z]+\)\//gu, '')
    .replace(/\/index$/u, '')
    .replace(/\[([A-Za-z]+)\]/gu, '$1')
    .replaceAll('/', '.');
}

/** The screen id of a route file path relative to apps/mobile/src/app, or null for a layout or special file. */
export function screenIdOf(relativePath: string): string | null {
  const noExt = relativePath.replace(/\.(?:tsx|ts|jsx|js)$/u, '');
  const last = noExt.split('/').at(-1) ?? '';
  if (last.startsWith('_') || last.startsWith('+')) return null;
  return noExt;
}
