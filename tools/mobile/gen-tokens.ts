/**
 * T-907 D1-D3: turns packages/ui/src/css/tokens.css into apps/mobile/src/ui/tokens.gen.ts, so the
 * app takes its colour, space, type and radius from the same source as web and never copies a value.
 *
 *   pnpm gen:mobile-tokens          writes the file
 *   pnpm gen:mobile-tokens --check  fails when the committed file differs (AC 2)
 *
 * This is a parser for that one file, not for CSS in general (D2): it reads the `:root` block and the
 * `[data-theme='dark']` block, accepts only `--ap-*: <value>;` lines, and throws on a name or a value
 * shape it has no rule for, so a new token is a decision, not a silent omission.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import { CONTRAST_PAIRS } from '../../packages/ui/src/contrast-pairs.ts';
import { ICON_SHAPES } from '../../packages/ui/src/icon-paths.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCE = 'packages/ui/src/css/tokens.css';
const TARGET = 'apps/mobile/src/ui/tokens.gen.ts';
const ICONS_TARGET = 'apps/mobile/src/ui/icons.gen.ts';

/** Tokens the app has no use for, each with the reason (D3). A token in neither list fails. */
export const SKIPPED: Readonly<Record<string, string>> = {
  '--ap-z-sticky': 'z-index layering is a web stacking concern; native views stack by tree order',
  '--ap-z-drawer': 'z-index layering is a web stacking concern; native views stack by tree order',
  '--ap-z-toast': 'z-index layering is a web stacking concern; native views stack by tree order',
  '--ap-z-skip': 'z-index layering is a web stacking concern; native views stack by tree order',
  '--ap-nav-width': 'the side navigation is a tab bar on a phone (T-907 section 2)',
  '--ap-primary-text': 'the T-110 alias of --ap-on-primary, kept on web until T-720 removes it',
};

export type Theme = 'light' | 'dark';
export type Kind = 'colour' | 'shadow' | 'fontSize' | 'space' | 'radius' | 'font';

const COLOUR_NAMES = new Set([
  'bg',
  'surface',
  'raised',
  'sunken',
  'border',
  'border-strong',
  'text',
  'text-muted',
  'primary',
  'primary-hover',
  'on-primary',
  'danger',
  'focus',
  'highlight',
]);

/** Which kind a token is by its name, or undefined when no rule covers it. */
export function kindOf(name: string): Kind | undefined {
  const n = name.replace(/^--ap-/u, '');
  if (COLOUR_NAMES.has(n) || /^tone-[a-z]+-(fg|bg)$/u.test(n)) return 'colour';
  if (/^shadow-\d+$/u.test(n)) return 'shadow';
  if (n === 'font-size' || /^text-(xs|sm|md|lg|xl|2xl)$/u.test(n)) return 'fontSize';
  if (/^space-\d+$/u.test(n)) return 'space';
  if (n === 'radius' || /^radius-[a-z]+$/u.test(n)) return 'radius';
  if (n === 'font' || n === 'font-mono') return 'font';
  return undefined;
}

export const camel = (name: string): string =>
  name.replace(/^--ap-/u, '').replace(/-([a-z0-9])/gu, (_m, c: string) => c.toUpperCase());

/** The `--ap-*` declarations of one block of the file. */
export function declarations(css: string, opener: string): Map<string, string> {
  const start = css.indexOf(`${opener} {`);
  if (start < 0) throw new Error(`tokens.css has no ${opener} block`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('\n}', open);
  if (close < 0) throw new Error(`the ${opener} block is not closed`);
  const out = new Map<string, string>();
  for (const raw of css.slice(open + 1, close).split('\n')) {
    const line = raw.replace(/\/\*.*?\*\//gu, '').trim();
    if (line === '' || line.startsWith('color-scheme:')) continue;
    const m = /^(--ap-[a-z0-9-]+):\s*([^;]+);$/u.exec(line);
    if (m === null) throw new Error(`${opener}: cannot read the line "${line}"`);
    out.set(m[1] as string, (m[2] as string).trim());
  }
  return out;
}

const HEX = /^#[0-9a-f]{6}$/u;

/** `1rem` is 16, `4px` is 4 (D3). */
export function length(value: string): number {
  const rem = /^(\d*\.?\d+)rem$/u.exec(value);
  if (rem !== null) return Number(rem[1]) * 16;
  const px = /^(\d+)px$/u.exec(value);
  if (px !== null) return Number(px[1]);
  throw new Error(`no rule for the length "${value}"`);
}

/** `0 1px 3px rgb(20 24 31 / 14%)` becomes `0 1px 3px rgba(20, 24, 31, 0.14)`; `none` is undefined. */
export function shadow(value: string): string | undefined {
  if (value === 'none') return undefined;
  const m = /^(.*?)\s*rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/u.exec(value);
  if (m === null) throw new Error(`no rule for the shadow "${value}"`);
  const alpha = Number((Number(m[5]) / 100).toFixed(4));
  return `${m[1]} rgba(${m[2]}, ${m[3]}, ${m[4]}, ${alpha})`;
}

/** The font stacks map to the platform's system fonts (D3). */
export function font(name: string, value: string): { ios: string; android: string } {
  if (name === '--ap-font' && value.startsWith('system-ui'))
    return { ios: 'System', android: 'sans-serif' };
  if (name === '--ap-font-mono' && value.startsWith('ui-monospace'))
    return { ios: 'Menlo', android: 'monospace' };
  throw new Error(`no rule for the font stack ${name}: "${value}"`);
}

interface Converted {
  colour: Map<string, string>;
  shadow: Map<string, string | undefined>;
  fontSize: Map<string, number>;
  space: Map<string, number>;
  radius: Map<string, number>;
  font: Map<string, { ios: string; android: string }>;
}

function convert(decls: Map<string, string>): Converted {
  const out: Converted = {
    colour: new Map(),
    shadow: new Map(),
    fontSize: new Map(),
    space: new Map(),
    radius: new Map(),
    font: new Map(),
  };
  for (const [name, value] of decls) {
    if (name in SKIPPED) continue;
    const kind = kindOf(name);
    if (kind === undefined) throw new Error(`no rule for the token ${name}; add one or skip it`);
    const key = camel(name);
    if (kind === 'colour') {
      if (!HEX.test(value)) throw new Error(`${name}: "${value}" is not #rrggbb`);
      out.colour.set(key, value);
    } else if (kind === 'shadow') out.shadow.set(key, shadow(value));
    else if (kind === 'font') out.font.set(key, font(name, value));
    else out[kind].set(key, length(value));
  }
  return out;
}

const literal = (m: Map<string, unknown>): string =>
  `{${[...m].map(([k, v]) => `${k}: ${v === undefined ? 'undefined' : JSON.stringify(v)}`).join(', ')}}`;

/** The generated module for a given tokens.css. Unformatted; `generate` runs prettier. */
export function render(css: string): string {
  const light = convert(declarations(css, ':root'));
  const dark = convert(declarations(css, "[data-theme='dark']"));
  for (const kind of ['colour', 'shadow'] as const)
    for (const k of light[kind].keys())
      if (!dark[kind].has(k)) throw new Error(`the dark theme does not define ${k}`);
  for (const k of ['colour', 'shadow'] as const)
    if (light[k].size !== dark[k].size) throw new Error('the dark theme defines extra tokens');
  const fixed = light;
  const pairs = CONTRAST_PAIRS.map(([fg, bg, min]) => [camel(fg), camel(bg), min]);
  for (const [fg, bg] of pairs)
    for (const k of [fg, bg] as string[])
      if (!light.colour.has(k))
        throw new Error(`a contrast pair names ${k}, which is not a colour`);
  return `// GENERATED by tools/mobile/gen-tokens.ts from ${SOURCE} (T-907). Do not edit: run pnpm gen:mobile-tokens.
// pnpm gen:mobile-tokens --check fails when this file is stale.

export type ThemeName = 'light' | 'dark';

export const colors = {
  light: ${literal(light.colour)},
  dark: ${literal(dark.colour)},
} as const;

export type ColorName = keyof typeof colors.light;

/** A CSS box-shadow string for React Native's \`boxShadow\`, or undefined where the theme has none. */
export const shadows: Record<ThemeName, Record<'shadow1' | 'shadow2', string | undefined>> = {
  light: ${literal(light.shadow)},
  dark: ${literal(dark.shadow)},
};

/** Font sizes in pt (iOS) and dp (Android): 1rem is 16. */
export const fontSize = ${literal(fixed.fontSize)} as const;

export const space = ${literal(fixed.space)} as const;

export const radius = ${literal(fixed.radius)} as const;

export const fonts = ${literal(fixed.font)} as const;

/** [foreground, background, minimum WCAG ratio], from packages/ui/src/contrast-pairs.ts (D5). */
export const contrastPairs: readonly (readonly [ColorName, ColorName, number])[] = ${JSON.stringify(pairs)};
`;
}

async function format(source: string, target: string): Promise<string> {
  const file = path.join(root, target);
  const config = (await prettier.resolveConfig(file)) ?? {};
  return prettier.format(source, { ...config, filepath: file });
}

export async function generate(css: string): Promise<string> {
  return format(render(css), TARGET);
}

/** The icon shapes, copied from packages/ui/src/icon-paths.ts (the app cannot import that package). */
export function renderIcons(): string {
  return `// GENERATED by tools/mobile/gen-tokens.ts from packages/ui/src/icon-paths.ts (T-907 D11). Do not edit: run pnpm gen:mobile-tokens.

export type IconShape =
  | { readonly d: string }
  | { readonly cx: number; readonly cy: number; readonly r: number };

export const ICON_SHAPES = ${JSON.stringify(ICON_SHAPES)} as const satisfies Record<string, readonly IconShape[]>;

export type IconName = keyof typeof ICON_SHAPES;
`;
}

export async function generateIcons(): Promise<string> {
  return format(renderIcons(), ICONS_TARGET);
}

async function main(): Promise<number> {
  const css = await readFile(path.join(root, SOURCE), 'utf8');
  const outputs: readonly [string, string][] = [
    [TARGET, await generate(css)],
    [ICONS_TARGET, await generateIcons()],
  ];
  const check = process.argv.includes('--check');
  let status = 0;
  for (const [target, next] of outputs) {
    const file = path.join(root, target);
    const current = await readFile(file, 'utf8').catch(() => '');
    if (next === current) continue;
    if (check) {
      console.error(`${target} is stale: run pnpm gen:mobile-tokens`);
      status = 1;
    } else await writeFile(file, next);
  }
  return status;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main());
