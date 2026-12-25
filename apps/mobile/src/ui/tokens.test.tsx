/**
 * T-907 D5/D7: the same contrast pairs as web run on the generated values (so a wrong conversion
 * fails here too), the theme resolves as D4 says, and the touch-target helpers hold the minimums.
 */
import { act, renderHook } from '@testing-library/react-native';
import * as ReactNative from 'react-native';
import { AccessibilityInfo } from 'react-native';
import type { ReactNode } from 'react';
import { hitSlopFor, minTarget, useReducedMotion } from './accessibility';
import { resolveTheme, ThemeProvider, useTheme } from './theme';
import { colors, contrastPairs, fonts, fontSize, radius, shadows, space } from './tokens.gen';

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  );
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe.each(['light', 'dark'] as const)('T-907 contrast on the generated %s tokens', (theme) => {
  it.each(contrastPairs.map((p) => [...p]))('%s on %s is at least %s:1', (fg, bg, min) => {
    const set = colors[theme];
    const f = set[fg as keyof typeof set];
    const b = set[bg as keyof typeof set];
    expect(f).toMatch(/^#[0-9a-f]{6}$/);
    expect(ratio(f, b)).toBeGreaterThanOrEqual(min as number);
  });
});

describe('generated values', () => {
  it('converts rem and px, and the system fonts', () => {
    expect(fontSize.textMd).toBe(16);
    expect(fontSize.text2xl).toBe(30);
    expect(space.space3).toBe(16);
    expect(radius.radiusLg).toBe(12);
    expect(fonts.font.ios).toBe('System');
    expect(shadows.light.shadow1).toContain('rgba(');
    expect(shadows.dark.shadow1).toBeUndefined();
  });
});

describe('theme (D4)', () => {
  it('uses the user choice over the system and falls back to light', () => {
    expect(resolveTheme('dark', 'light')).toBe('dark');
    expect(resolveTheme('light', 'dark')).toBe('light');
    expect(resolveTheme('system', 'dark')).toBe('dark');
    expect(resolveTheme('system', 'light')).toBe('light');
    expect(resolveTheme('system', null)).toBe('light');
  });

  it('useTheme gives the token set for the preference', async () => {
    const wrap = (preference: 'system' | 'light' | 'dark') =>
      function Wrapper({ children }: { children: ReactNode }) {
        return <ThemeProvider preference={preference}>{children}</ThemeProvider>;
      };
    const dark = await renderHook(() => useTheme(), { wrapper: wrap('dark') });
    expect(dark.result.current.colors.bg).toBe(colors.dark.bg);
    const light = await renderHook(() => useTheme(), { wrapper: wrap('light') });
    expect(light.result.current.colors.bg).toBe(colors.light.bg);
    jest.spyOn(ReactNative, 'useColorScheme').mockReturnValue('dark');
    const system = await renderHook(() => useTheme(), { wrapper: wrap('system') });
    expect(system.result.current.name).toBe('dark');
  });
});

describe('touch targets (D7)', () => {
  it('is 44 on iOS and 48 on Android', () => {
    expect(minTarget('ios')).toBe(44);
    expect(minTarget('android')).toBe(48);
  });

  it.each(['ios', 'android'] as const)(
    'hitSlop brings a 32 icon button to the %s minimum',
    (os) => {
      const slop = hitSlopFor(32, 32, os);
      expect(32 + slop.left + slop.right).toBeGreaterThanOrEqual(minTarget(os));
      expect(32 + slop.top + slop.bottom).toBeGreaterThanOrEqual(minTarget(os));
    },
  );

  it('adds nothing to a control already large enough', () => {
    expect(hitSlopFor(60, 50, 'android')).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
  });
});

describe('reduced motion (D8)', () => {
  it('reads the system setting and follows changes', async () => {
    let listener: ((on: boolean) => void) | undefined;
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation(((
      _e: string,
      cb: (on: boolean) => void,
    ) => {
      listener = cb;
      return { remove: jest.fn() };
    }) as never);
    const { result } = await renderHook(() => useReducedMotion());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBe(true);
    await act(async () => {
      listener?.(false);
    });
    expect(result.current).toBe(false);
  });
});
