/**
 * The screen a crash happened on, as a MOBILE_SCREENS id (T-936 section 3). expo-router's segments
 * drop a trailing `index`, so both forms are tried; a route outside the table reports `index`.
 */
import { MOBILE_SCREENS, type MobileScreen } from '@autopilot/contracts';

const SCREENS: ReadonlySet<string> = new Set(MOBILE_SCREENS);

export function screenIdOf(segments: readonly string[]): MobileScreen {
  const path = segments.join('/');
  for (const id of [path === '' ? 'index' : path, `${path}/index`])
    if (SCREENS.has(id)) return id as MobileScreen;
  return 'index';
}

let current: MobileScreen = 'index';

/** The root layout tells the tracker where the app is; the crash handler reads it. */
export function setCurrentScreen(segments: readonly string[]): void {
  current = screenIdOf(segments);
}

export function currentScreen(): MobileScreen {
  return current;
}
