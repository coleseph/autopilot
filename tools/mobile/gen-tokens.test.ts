/**
 * T-907 (acceptance criterion 2): the committed native token file follows tokens.css, and the check fails when the CSS
 * moves and the file does not. The generator is a narrow parser (D2), so each shape it takes and each
 * one it refuses is pinned here.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  camel,
  declarations,
  font,
  generate,
  generateIcons,
  kindOf,
  length,
  render,
  shadow,
} from './gen-tokens.ts';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');
const css = read('packages/ui/src/css/tokens.css');

describe('T-907 token check: the token file is generated from tokens.css', () => {
  it('T-907 token check: the committed tokens.gen.ts is what the generator writes now', async () => {
    expect(await generate(css)).toBe(read('apps/mobile/src/ui/tokens.gen.ts'));
  });

  it('T-907 token check: a colour changed in the CSS makes the check fail until the file is regenerated', async () => {
    const changed = css.replace('--ap-primary: #1d4ed8;', '--ap-primary: #1d4ed9;');
    expect(changed).not.toBe(css);
    expect(await generate(changed)).not.toBe(read('apps/mobile/src/ui/tokens.gen.ts'));
  });

  it('T-907 token check: a new token with no rule stops the generator instead of being dropped', () => {
    const added = css.replace('--ap-space-6: 64px;', '--ap-space-6: 64px;\n  --ap-sparkle: 3px;');
    expect(() => render(added)).toThrow(/no rule for the token --ap-sparkle/u);
  });

  it('refuses a colour that is not #rrggbb and a dark theme that misses a token', () => {
    expect(() => render(css.replace('--ap-bg: #ffffff;', '--ap-bg: white;'))).toThrow(
      /not #rrggbb/u,
    );
    const dark = css.indexOf("[data-theme='dark'] {");
    const cut = css.slice(0, dark) + css.slice(dark).replace(/\n {2}--ap-focus: [^;]+;/u, '');
    expect(() => render(cut)).toThrow(/dark theme does not define focus/u);
  });
});

describe('the icon shapes are copied from packages/ui', () => {
  it('T-907 token check: the committed icons.gen.ts is what the generator writes now', async () => {
    expect(await generateIcons()).toBe(read('apps/mobile/src/ui/icons.gen.ts'));
  });
});

describe('value conversion (D3)', () => {
  it('turns rem and px into numbers', () => {
    expect(length('1rem')).toBe(16);
    expect(length('0.875rem')).toBe(14);
    expect(length('1.875rem')).toBe(30);
    expect(length('4px')).toBe(4);
    expect(() => length('2em')).toThrow(/no rule/u);
  });

  it('writes shadows for boxShadow and maps none to undefined', () => {
    expect(shadow('0 1px 3px rgb(20 24 31 / 14%)')).toBe('0 1px 3px rgba(20, 24, 31, 0.14)');
    expect(shadow('none')).toBeUndefined();
    expect(() => shadow('0 1px #000')).toThrow(/no rule/u);
  });

  it('maps the font stacks to the platform system fonts and refuses others', () => {
    expect(font('--ap-font', "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif")).toEqual({
      ios: 'System',
      android: 'sans-serif',
    });
    expect(font('--ap-font-mono', 'ui-monospace, Menlo')).toEqual({
      ios: 'Menlo',
      android: 'monospace',
    });
    expect(() => font('--ap-font', 'Georgia, serif')).toThrow(/no rule/u);
  });

  it('names tokens in camel case and sorts each into its kind', () => {
    expect(camel('--ap-tone-info-fg')).toBe('toneInfoFg');
    expect(kindOf('--ap-border-strong')).toBe('colour');
    expect(kindOf('--ap-text-xl')).toBe('fontSize');
    expect(kindOf('--ap-text-muted')).toBe('colour');
    expect(kindOf('--ap-radius-lg')).toBe('radius');
    expect(kindOf('--ap-z-toast')).toBeUndefined();
  });

  it('reads only --ap-* lines and fails on anything else in the block', () => {
    expect([...declarations(css, ':root').keys()]).toContain('--ap-primary');
    expect(() => declarations(':root {\n  margin: 0;\n}', ':root')).toThrow(/cannot read/u);
  });
});
