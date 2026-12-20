/**
 * T-719 section 3.1/10: every colour pair the design system relies on meets WCAG 2.x contrast in
 * both themes (4.5:1 text, 3:1 UI boundaries), and the two dark blocks in tokens.css agree, so a
 * later colour change cannot quietly break AA or make the themes drift.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('./css/tokens.css', import.meta.url)), 'utf8');

function block(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no block for ${selector}`);
  const end = css.indexOf('\n  }', css.indexOf('{', start));
  const rangeEnd = selector.startsWith(':root:not') ? end : css.indexOf('\n}', start);
  const body = css.slice(start, rangeEnd);
  const vars = new Map<string, string>();
  for (const m of body.matchAll(/(--ap-[a-z0-9-]+):\s*([^;]+);/gu))
    vars.set(m[1] ?? '', (m[2] ?? '').trim());
  return vars;
}

const light = block(':root');
const darkMedia = block(":root:not([data-theme='light'])");
const darkAttr = block("[data-theme='dark']");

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

const TEXT = 4.5;
const UI = 3;
const TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const;
const pairs: readonly (readonly [string, string, number])[] = [
  ...['--ap-bg', '--ap-surface', '--ap-raised', '--ap-sunken'].map(
    (bg) => ['--ap-text', bg, TEXT] as const,
  ),
  ['--ap-text-muted', '--ap-bg', TEXT],
  ['--ap-text-muted', '--ap-surface', TEXT],
  ['--ap-primary', '--ap-bg', TEXT],
  ['--ap-primary-hover', '--ap-bg', TEXT],
  ['--ap-on-primary', '--ap-primary', TEXT],
  ['--ap-on-primary', '--ap-danger', TEXT],
  ['--ap-danger', '--ap-bg', TEXT],
  ['--ap-text', '--ap-highlight', TEXT],
  ['--ap-border-strong', '--ap-bg', UI],
  ['--ap-border-strong', '--ap-surface', UI],
  ['--ap-focus', '--ap-bg', UI],
  ['--ap-focus', '--ap-surface', UI],
  ...TONES.map((t) => [`--ap-tone-${t}-fg`, `--ap-tone-${t}-bg`, TEXT] as const),
];

describe.each([
  ['light', light],
  ['dark', darkAttr],
])('%s theme contrast', (_name, vars) => {
  it.each(pairs)('%s on %s is at least %s:1', (fg, bg, min) => {
    const f = vars.get(fg);
    const b = vars.get(bg);
    expect(f, fg).toMatch(/^#[0-9a-f]{6}$/u);
    expect(b, bg).toMatch(/^#[0-9a-f]{6}$/u);
    expect(ratio(f ?? '', b ?? '')).toBeGreaterThanOrEqual(min);
  });
});

describe('themes', () => {
  it('the system-preference dark block equals the explicit dark block', () => {
    expect(Object.fromEntries(darkMedia)).toEqual(Object.fromEntries(darkAttr));
  });
  it('dark overrides every colour the light theme defines', () => {
    const colours = [...light.keys()].filter((k) => /^#|rgb/u.test(light.get(k) ?? ''));
    for (const k of colours) expect(darkAttr.has(k), k).toBe(true);
  });
});
