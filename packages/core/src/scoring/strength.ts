/**
 * Application strength (doc 04 section 10): fit × materials quality × timing × warm path, shown
 * per application. Every factor is returned so the UI can say what would raise it.
 */
export interface MaterialsQuality {
  /** Share of generated claims backed by fact ids (provenance validator, T-401), 0..1. */
  readonly provenanceCoverage: number;
  /** Share of bullets with a concrete metric or named tool, 0..1. */
  readonly specificity: number;
  /** Voice similarity to the user's samples (T-209), 0..1. */
  readonly voiceScore: number;
}

export interface StrengthInput {
  /** Calibrated fit, 0..100. */
  readonly fit: number;
  /** Null until materials are generated: a neutral 0.8 is used and reported. */
  readonly materials: MaterialsQuality | null;
  readonly daysSincePosting: number | null;
  readonly warmPath: boolean;
}

export interface Strength {
  readonly score: number;
  readonly factors: {
    readonly fit: number;
    readonly materials: number;
    readonly timing: number;
    readonly warmPath: number;
  };
}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
const r3 = (n: number): number => Math.round(n * 1000) / 1000;

export const NEUTRAL_MATERIALS = 0.8;
export const WARM_PATH_BONUS = 1.15;

/** Full credit for the first 3 days, then linear down to 0.6 at 30 days and flat after. */
export function timingFactor(days: number | null): number {
  if (days === null) return 0.85;
  if (days <= 3) return 1;
  if (days >= 30) return 0.6;
  return r3(1 - (0.4 * (days - 3)) / 27);
}

export function applicationStrength(input: StrengthInput): Strength {
  const fit = clamp01(input.fit / 100);
  const m = input.materials;
  const materials =
    m === null
      ? NEUTRAL_MATERIALS
      : r3((clamp01(m.provenanceCoverage) + clamp01(m.specificity) + clamp01(m.voiceScore)) / 3);
  const timing = timingFactor(input.daysSincePosting);
  const warmPath = input.warmPath ? WARM_PATH_BONUS : 1;
  const score = Math.min(100, Math.round(fit * materials * timing * warmPath * 1000) / 10);
  return { score, factors: { fit: r3(fit), materials, timing, warmPath } };
}
