/**
 * How a job gets sent, in one closed word (T-962 AC 3). Read from what lane policy v2 would decide
 * now (`placeApplication`), so the sentence on a job can never disagree with the lane decision:
 * the person's choice, the hiring system's switch and terms entry, and the person's approval all
 * come through the placement. The send check still decides when the person sends.
 */
import type { SendHow } from '@autopilot/contracts';
import type { Placement, PlacementReasonCode } from './placement.js';

/** Manual reasons that mean the hiring system cannot be filled in by us at all. */
const CANNOT_FILL: ReadonlySet<PlacementReasonCode> = new Set([
  'policy_input_invalid',
  'ats_manual_only',
  'ats_unsupported',
  'assessment_required',
  'form_unknown',
  'terms_bar_automation',
]);

export function sendHowOf(placement: Placement): SendHow {
  const codes = placement.reasons.map((r) => r.code);
  if (placement.outcome === 'send') return 'send_for_you';
  if (placement.outcome === 'manual' && codes.some((c) => CANNOT_FILL.has(c))) {
    return 'cannot_fill';
  }
  // An account may be needed on the employer's site: we fill each step there, the person sends.
  if (codes.includes('account_required')) return 'fill_steps';
  // Click, ask, wait, skip, and a Manual that is only the person's own choice: we fill, they press Submit.
  return 'fill_you_submit';
}
