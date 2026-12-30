/**
 * Every root-stack route but the sign-in gate is declared inside `Stack.Protected` (T-912 part 4).
 * expo-router adds a route the layout does not name outside the guard, so a new route left out of
 * `_layout.tsx` would open while signed out. A route that must work signed out is named here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MOBILE_SCREENS } from '@autopilot/contracts';

/** Routes that must open with no session, each with its reason. None yet. */
const SIGNED_OUT_EXEMPT: Readonly<Record<string, string>> = {};

/** The root stack's name for a screen: its first route group, or the whole path. */
const stackNameOf = (screen: string): string =>
  screen.startsWith('(') ? screen.slice(0, screen.indexOf(')') + 1) : screen;

describe('route guard (T-912 part 4)', () => {
  it('T-912 AC 4: declares every root route inside Stack.Protected', () => {
    const layout = readFileSync(join(__dirname, '../app/_layout.tsx'), 'utf8');
    const guarded =
      /<Stack\.Protected[^>]*>([\s\S]*?)<\/Stack\.Protected>/u.exec(layout)?.[1] ?? '';
    const names = new Set(
      MOBILE_SCREENS.filter((s) => s !== 'none' && s !== 'index').map(stackNameOf),
    );
    const missing = [...names].filter(
      (n) => !(n in SIGNED_OUT_EXEMPT) && !guarded.includes(`<Stack.Screen name="${n}" />`),
    );
    expect(missing).toEqual([]);
  });
});
