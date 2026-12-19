/**
 * Outcome facts (T-507): one denormalised row per submitted application. Pure types and the
 * classification of what counts as a response, so the db pipeline and the rules agree.
 */
export const LANES = ['auto', 'one_tap', 'manual'] as const;
export type Lane = (typeof LANES)[number];

/** What came back. `pending` is excluded from every rate (the outcome is not known yet). */
export const RESPONSES = ['positive', 'rejected', 'acknowledged', 'none', 'pending'] as const;
export type Response = (typeof RESPONSES)[number];

export const FIT_BANDS = ['<60', '60-70', '70-80', '80+', 'unknown'] as const;
export type FitBand = (typeof FIT_BANDS)[number];

export interface OutcomeFact {
  readonly applicationId: string;
  readonly lane: Lane | null;
  readonly fitBand: FitBand;
  readonly source: string | null;
  readonly postingAgeDays: number | null;
  readonly coverLetter: boolean | null;
  readonly resumeVariantId: string | null;
  readonly response: Response;
  readonly timeToResponseH: number | null;
}

/** Lowest score in a band (null for `unknown`); the fit-threshold rule compares whole bands. */
export const BAND_FLOOR: Readonly<Record<FitBand, number | null>> = {
  '<60': 0,
  '60-70': 60,
  '70-80': 70,
  '80+': 80,
  unknown: null,
};

export function fitBandOf(score: number | null): FitBand {
  if (score === null || !Number.isFinite(score)) return 'unknown';
  if (score < 60) return '<60';
  if (score < 70) return '60-70';
  if (score < 80) return '70-80';
  return '80+';
}

/** Application states that mean a person on the other side wants to continue. */
export const POSITIVE_STATES = [
  'assessment',
  'interview_requested',
  'interviewing',
  'offer',
] as const;

/** Maps an application's current state to its response; null when it is not an outcome (withdrawn, not submitted). */
export function responseOfState(state: string): Response | null {
  if ((POSITIVE_STATES as readonly string[]).includes(state)) return 'positive';
  switch (state) {
    case 'rejected':
      return 'rejected';
    case 'acknowledged':
      return 'acknowledged';
    case 'ghosted':
      return 'none';
    case 'submitted':
      return 'pending';
    default:
      return null;
  }
}

/** A response counts as the success the rates measure: an interview-track reply. */
export const isPositive = (f: OutcomeFact): boolean => f.response === 'positive';

/** Facts whose outcome is known: pending ones would drag every rate down. */
export const resolved = (facts: readonly OutcomeFact[]): OutcomeFact[] =>
  facts.filter((f) => f.response !== 'pending');
