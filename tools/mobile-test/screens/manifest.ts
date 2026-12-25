/** The screen manifest (apps/mobile/e2e/screens.manifest.ts), validated before any browser opens. */
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

export const ScreenEntry = z.strictObject({
  screen: z.string().regex(/^[a-z][a-z0-9-]*$/),
  route: z.string().regex(/^\/[A-Za-z0-9/_-]*$/),
  scenario: z.string().min(1),
  ready: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/),
});
export type ScreenEntry = z.infer<typeof ScreenEntry>;

export const Manifest = z
  .array(ScreenEntry)
  .min(1)
  .refine((all) => new Set(all.map((e) => `${e.screen}.${e.scenario}`)).size === all.length, {
    error: 'two entries share a screen and scenario, so their files would collide',
  });

export async function loadManifest(file: string): Promise<ScreenEntry[]> {
  const mod = (await import(pathToFileURL(file).href)) as { SCREENS?: unknown };
  return Manifest.parse(mod.SCREENS);
}

export const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 430, height: 932 },
] as const;
export const SCHEMES = ['light', 'dark'] as const;
export type Scheme = (typeof SCHEMES)[number];

/** `<screen>.<scenario>.<390|430>.<light|dark>.png` (T-908 section 5). */
export function shotName(entry: ScreenEntry, width: number, scheme: Scheme): string {
  return `${entry.screen}.${entry.scenario}.${width}.${scheme}.png`;
}
