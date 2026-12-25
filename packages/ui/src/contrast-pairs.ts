/**
 * The colour pairs the design system relies on and the WCAG 2.x ratio each must reach (T-719
 * section 3.1, T-907 D5). Web's tokens.test.ts runs them against tokens.css; the app's generator
 * copies them into apps/mobile/src/ui/tokens.gen.ts, so the same list also runs on the converted
 * values (apps/mobile cannot import this package).
 */
export const TEXT_RATIO = 4.5;
export const UI_RATIO = 3;

export const TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const;

/** [foreground token, background token, minimum ratio]; names are the CSS custom properties. */
export const CONTRAST_PAIRS: readonly (readonly [string, string, number])[] = [
  ...['--ap-bg', '--ap-surface', '--ap-raised', '--ap-sunken'].map(
    (bg) => ['--ap-text', bg, TEXT_RATIO] as const,
  ),
  ['--ap-text-muted', '--ap-bg', TEXT_RATIO],
  ['--ap-text-muted', '--ap-surface', TEXT_RATIO],
  ['--ap-primary', '--ap-bg', TEXT_RATIO],
  ['--ap-primary-hover', '--ap-bg', TEXT_RATIO],
  ['--ap-on-primary', '--ap-primary', TEXT_RATIO],
  ['--ap-on-primary', '--ap-danger', TEXT_RATIO],
  ['--ap-danger', '--ap-bg', TEXT_RATIO],
  ['--ap-text', '--ap-highlight', TEXT_RATIO],
  ['--ap-border-strong', '--ap-bg', UI_RATIO],
  ['--ap-border-strong', '--ap-surface', UI_RATIO],
  ['--ap-focus', '--ap-bg', UI_RATIO],
  ['--ap-focus', '--ap-surface', UI_RATIO],
  ...TONES.map((t) => [`--ap-tone-${t}-fg`, `--ap-tone-${t}-bg`, TEXT_RATIO] as const),
];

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

/** WCAG contrast ratio of two `#rrggbb` colours. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
