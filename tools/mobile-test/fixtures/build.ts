/**
 * Seeded builders for fixtures (T-908 section 2): ids and times come from a counter and a fixed
 * clock, so screenshots and flows are stable run to run.
 */
export const FIXED_NOW = Date.UTC(2027, 0, 15, 12, 0, 0);

export interface Seeded {
  /** The next UUID-shaped id (version 7 bits), deterministic for the seed. */
  id(): string;
  /** An ISO timestamp `minutesAgo` before the fixed clock. */
  iso(minutesAgo?: number): string;
}

export function seeded(seed: number): Seeded {
  let n = 0;
  const hex = (value: number, width: number): string => value.toString(16).padStart(width, '0');
  return {
    id() {
      n += 1;
      return `018f${hex(seed & 0xffff, 4)}-0000-7000-8000-${hex(n, 12)}`;
    },
    iso: (minutesAgo = 0) => new Date(FIXED_NOW - minutesAgo * 60_000).toISOString(),
  };
}
