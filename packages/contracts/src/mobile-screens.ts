/**
 * The phone app's screen ids (T-936 section 3): one per expo-router route file under
 * apps/mobile/src/app, named by its path without the extension (`index`, `settings/devices`).
 * `none` is a crash or a slow render before any screen has mounted. A route file without an id
 * here fails mobile-screens.test.ts, so a new screen cannot ship unnamed.
 */
export const MOBILE_SCREENS = ['none', 'index'] as const;
export type MobileScreen = (typeof MOBILE_SCREENS)[number];

/** The screen id of a route file path relative to apps/mobile/src/app, or null for a layout or special file. */
export function screenIdOf(relativePath: string): string | null {
  const noExt = relativePath.replace(/\.(?:tsx|ts|jsx|js)$/u, '');
  const last = noExt.split('/').at(-1) ?? '';
  if (last.startsWith('_') || last.startsWith('+')) return null;
  return noExt;
}
