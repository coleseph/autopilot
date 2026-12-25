import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOBILE_SCREENS, screenIdOf } from './mobile-screens';

const APP_DIR = join(__dirname, '../../../apps/mobile/src/app');

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return /\.(?:tsx|ts)$/u.test(name) && !/\.test\.tsx?$/u.test(name)
      ? [relative(APP_DIR, full)]
      : [];
  });
}

describe('mobile screen ids (T-936 section 3)', () => {
  it('names every expo-router screen, and nothing else', () => {
    const screens = routeFiles(APP_DIR)
      .map((f) => screenIdOf(f.split('\\').join('/')))
      .filter((s): s is string => s !== null)
      .sort();
    expect(screens).toEqual(MOBILE_SCREENS.filter((s) => s !== 'none').sort());
  });

  it('skips layouts and special files, and keeps folders in the id', () => {
    expect(screenIdOf('_layout.tsx')).toBeNull();
    expect(screenIdOf('+not-found.tsx')).toBeNull();
    expect(screenIdOf('settings/devices.tsx')).toBe('settings/devices');
    expect(screenIdOf('(tabs)/index.tsx')).toBe('(tabs)/index');
  });
});
