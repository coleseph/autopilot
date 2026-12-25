/**
 * The shapes of the icon set, as plain data (T-907 D11). Web draws them as inline SVG
 * (icons.tsx); the app's generator copies them into apps/mobile/src/ui/icons.gen.ts, so one set
 * serves both. 20 by 20 viewBox, drawn with a 2 unit round stroke in the current colour.
 */
export type IconShape =
  { readonly d: string } | { readonly cx: number; readonly cy: number; readonly r: number };

export const ICON_SHAPES = {
  menu: [{ d: 'M3 5h14M3 10h14M3 15h14' }],
  close: [{ d: 'M5 5l10 10M15 5L5 15' }],
  chevronDown: [{ d: 'M5 8l5 5 5-5' }],
  chevronLeft: [{ d: 'M12 5l-5 5 5 5' }],
  check: [{ d: 'M4 10.5l4 4 8-9' }],
  alert: [{ d: 'M10 3l8 14H2L10 3zM10 8v4M10 14.5v.01' }],
  info: [{ cx: 10, cy: 10, r: 8 }, { d: 'M10 9v5M10 6.5v.01' }],
  external: [{ d: 'M8 4H4v12h12v-4M11 3h6v6M17 3l-8 8' }],
  spinner: [{ d: 'M10 2a8 8 0 1 0 8 8' }],
} as const satisfies Record<string, readonly IconShape[]>;

export type IconName = keyof typeof ICON_SHAPES;
