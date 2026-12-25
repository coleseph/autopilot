/**
 * T-719 section 3.1/10: every colour pair the design system relies on meets WCAG 2.x contrast in
 * both themes (4.5:1 text, 3:1 UI boundaries), and the two dark blocks in tokens.css agree, so a
 * later colour change cannot quietly break AA or make the themes drift.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONTRAST_PAIRS as pairs, contrastRatio as ratio } from './contrast-pairs.js';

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
