/**
 * Shared inputs for the lane policy v2 tests (T-956). Not a test file, and not mutated.
 */
import type { CoverRefusal, LanePolicyInputV2 } from '@autopilot/contracts';
import { placeApplication } from './placement.js';

/** An application everything allows to go out automatically. */
export const SENDABLE: LanePolicyInputV2 = {
  stage: 'draft',
  ats: { kind: 'greenhouse', adapterReady: true },
  accountRequired: false,
  assessmentRequired: false,
  form: {
    known: true,
    unknownRequiredFields: 0,
    untrustedRequiredFields: 0,
    minRequiredConfidence: 0.99,
  },
  riskyIntents: [{ intent: 'work_authorization', confirmed: true }],
  knockoutUnknowns: 0,
  autonomy: 'auto',
  autoAvailable: true,
  systemOpen: true,
  terms: 'auto_allowed',
  interactiveCheckDaysAgo: null,
  cover: { covered: true },
  certification: false,
  reservedBy: 'placer',
  dailyRemaining: 3,
  jobOpen: true,
  duplicateApplied: false,
  scam: false,
  companyExcluded: false,
  companyConfirmed: true,
  fit: { score: 82, minimum: 70 },
};

export const not = (reason: CoverRefusal) => ({ covered: false as const, reason });
export const with_ = (over: Partial<LanePolicyInputV2>): LanePolicyInputV2 => ({
  ...SENDABLE,
  ...over,
});
export const codes = (i: unknown) => placeApplication(i).reasons.map((r) => r.code);

/** The T-998 employer reasons: their rows are in placement.employer.test.ts. */
export const EMPLOYER_REASON_CODES = [
  'employer_unanswered',
  'employer_never',
  'employer_uncertain',
] as const;
