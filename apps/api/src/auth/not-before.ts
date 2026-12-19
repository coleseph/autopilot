/**
 * The bulk revocation floors as the API reads them (T-510 CO-8 part 3). Cached for 15 s so an
 * operator's change reaches every API task within seconds without a database read per request.
 * On a read error the last known floors stay in force; with none known yet the read throws and
 * the request fails (503), never "no floor".
 */
import { AppError } from '@autopilot/contracts';
import type { Clock } from './types.js';

export interface Floors {
  /** Seconds since epoch, or null. Web sessions signed in before it are invalid. */
  readonly sessions: number | null;
  /** Seconds since epoch, or null. Pairings created and extension tokens issued before it are invalid. */
  readonly pairings: number | null;
}

export const NO_FLOORS: Floors = { sessions: null, pairings: null };
export const FLOOR_CACHE_MS = 15_000;

export type FloorGate = () => Promise<Floors>;

export function createFloorGate(
  load: () => Promise<{ sessions: Date | null; pairings: Date | null }>,
  now: Clock,
): FloorGate {
  let known: { floors: Floors; at: number } | null = null;
  const toS = (d: Date | null) => (d === null ? null : Math.floor(d.getTime() / 1000));
  return async () => {
    const t = now();
    if (known !== null && t - known.at < FLOOR_CACHE_MS) return known.floors;
    try {
      const f = await load();
      known = { floors: { sessions: toS(f.sessions), pairings: toS(f.pairings) }, at: t };
      return known.floors;
    } catch {
      if (known !== null) return known.floors;
      throw new AppError('unavailable', 'Service unavailable');
    }
  };
}
