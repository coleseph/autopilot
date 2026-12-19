import { createHash } from 'node:crypto';
import type { Vendor } from './model.js';

function digest(input: string): string {
  return createHash('sha1').update(input).digest('hex');
}

/** Greenhouse uses numeric job ids; Lever and Ashby use UUIDs. All are deterministic per variant. */
export function jobIdFor(vendor: Vendor, variantId: string): string {
  const h = digest(`${vendor}:${variantId}`);
  if (vendor === 'greenhouse')
    return String(4_000_000_000 + (parseInt(h.slice(0, 7), 16) % 900_000_000));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Stable small number derived from a field key, used for `question_<n>` style names. */
export function questionNumber(vendor: Vendor, key: string): number {
  return 10_000_000 + (parseInt(digest(`${vendor}:q:${key}`).slice(0, 6), 16) % 9_000_000);
}

export function fieldUuid(key: string): string {
  const h = digest(`ashby:f:${key}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
