/**
 * Versioned fit weights and calibration (doc 04 section 10). A version is immutable once any
 * match stores it: change the numbers by adding a new version, never by editing one. T-507 fits
 * new knots from outcomes; until then V1 is a hand-set monotone curve.
 */
import type { ComponentKey } from './types.js';

export interface FitWeights {
  readonly version: string;
  readonly weights: Readonly<Record<ComponentKey, number>>;
  /** Piecewise-linear map from the raw 0..1 sum to a 0..100 score: strictly increasing x, non-decreasing y. */
  readonly knots: readonly (readonly [number, number])[];
}

/**
 * Skills and level carry most of the weight: pay floor, work mode and area are already hard
 * filters, so their components only rank among jobs that passed them.
 */
export const FIT_WEIGHTS_V1: FitWeights = {
  version: 'fit-w1',
  weights: {
    requirementCoverage: 0.45,
    seniorityFit: 0.25,
    compFit: 0.1,
    locationFit: 0.05,
    recency: 0.05,
    rerank: 0.1,
  },
  knots: [
    [0, 0],
    [0.4, 10],
    [0.6, 35],
    [0.75, 60],
    [0.9, 85],
    [1, 100],
  ],
};

export const CURRENT_FIT_WEIGHTS = FIT_WEIGHTS_V1;

/** Throws on a malformed version; run by the unit tests for every exported version. */
export function assertValidWeights(w: FitWeights): void {
  const values = Object.values(w.weights);
  if (values.some((v) => !(v >= 0)) || values.reduce((a, b) => a + b, 0) <= 0)
    throw new Error(`${w.version}: weights must be non-negative with a positive sum`);
  const k = w.knots;
  const first = k[0];
  const last = k[k.length - 1];
  if (!first || !last || first[0] !== 0 || last[0] !== 1)
    throw new Error(`${w.version}: knots must span x = 0..1`);
  for (let i = 1; i < k.length; i++) {
    const [x0, y0] = k[i - 1] ?? [0, 0];
    const [x1, y1] = k[i] ?? [0, 0];
    if (!(x1 > x0) || y1 < y0 || y0 < 0 || y1 > 100)
      throw new Error(
        `${w.version}: knots must be increasing in x, non-decreasing in y, within 0..100`,
      );
  }
}

/** Raw 0..1 to a calibrated 0..100 (rounded to one decimal). */
export function calibrate(raw: number, knots: FitWeights['knots']): number {
  const x = Math.min(1, Math.max(0, raw));
  for (let i = 1; i < knots.length; i++) {
    const [x0, y0] = knots[i - 1] ?? [0, 0];
    const [x1, y1] = knots[i] ?? [1, 100];
    if (x <= x1) {
      const y = y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
      return Math.round(y * 10) / 10;
    }
  }
  return knots[knots.length - 1]?.[1] ?? 100;
}
