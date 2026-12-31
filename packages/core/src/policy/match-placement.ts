/**
 * Lane policy v2 at the match stage (T-956 part 4, docs/design/T-956.md section 6, "Placement").
 * Pure: the match workflow loads the facts and stores the answer on `matches`. The form is not
 * read yet, so the placement is provisional; the draft step and the send check place again.
 *
 * Nothing is reserved yet (`reservedBy` is null), so a weak fit is a skip here and the placer
 * never takes it. Today's limit is judged when the application is drafted and when it is sent,
 * never stored on a match.
 */
import type { CoverRefusal, Lane, LanePolicyInputV2, TermsVerdict } from '@autopilot/contracts';
import type { ApprovalRow } from './approval.js';

export type MatchStageCover =
  { readonly covered: true } | { readonly covered: false; readonly reason: CoverRefusal };

/**
 * What the person's approval says about a match before any form is read: only its profile-level
 * refusals (design section 4). Anything unreadable is "no approval".
 */
export function matchStageCover(
  approval: ApprovalRow | null,
  match: { readonly profileId: string; readonly companyId: string | null },
  currentVersion: number,
): MatchStageCover {
  try {
    if (approval === null) return { covered: false, reason: 'no_approval' };
    if (approval.status !== 'active') return { covered: false, reason: 'withdrawn' };
    if (!Number.isInteger(approval.textVersion) || approval.textVersion < currentVersion)
      return { covered: false, reason: 'outdated_text' };
    if (!approval.scope.profileIds.includes(match.profileId))
      return { covered: false, reason: 'profile_not_covered' };
    if (approval.scope.excludedCompanyIds.some((id) => id === match.companyId))
      return { covered: false, reason: 'company_excluded' };
    return { covered: true };
  } catch {
    return { covered: false, reason: 'no_approval' };
  }
}

export interface MatchStageFacts {
  readonly ats: { readonly kind: string | null; readonly adapterReady: boolean };
  /** The profile's autonomy after inheritance. */
  readonly autonomy: Lane;
  /** The T-959 switch lets this person send automatically on this hiring system. */
  readonly routeOpen: boolean;
  readonly terms: TermsVerdict;
  readonly interactiveCheckDaysAgo: number | null;
  readonly cover: MatchStageCover;
  /** Eligibility questions the scorer could not answer from the profile. */
  readonly knockoutUnknowns: number;
  /** The company is on the profile's own exclusion list. */
  readonly companyExcluded: boolean;
  /** A board a verifier or the staff confirmed (T-894): an unconfirmed one is never sent to. */
  readonly companyConfirmed: boolean;
  readonly fit: { readonly score: number | null; readonly minimum: number };
}

export function matchStagePlacementInput(f: MatchStageFacts): LanePolicyInputV2 {
  return {
    stage: 'match',
    ats: { kind: f.ats.kind, adapterReady: f.ats.adapterReady },
    accountRequired: false,
    assessmentRequired: false,
    form: {
      known: false,
      unknownRequiredFields: 0,
      untrustedRequiredFields: 0,
      minRequiredConfidence: null,
    },
    riskyIntents: [],
    knockoutUnknowns: f.knockoutUnknowns,
    autonomy: f.autonomy,
    autoAvailable: f.routeOpen,
    systemOpen: f.routeOpen,
    terms: f.terms,
    interactiveCheckDaysAgo: f.interactiveCheckDaysAgo,
    cover: f.cover,
    certification: false,
    reservedBy: null,
    // Not judged on a match: one send is always "left", so no match waits for tomorrow.
    dailyRemaining: 1,
    // A closed job's match is removed and a second copy of a posting is never matched (T-952).
    jobOpen: true,
    duplicateApplied: false,
    scam: false,
    companyExcluded: f.companyExcluded,
    companyConfirmed: f.companyConfirmed,
    fit: { score: f.fit.score, minimum: f.fit.minimum },
  };
}
