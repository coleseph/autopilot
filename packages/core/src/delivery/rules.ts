/**
 * Reviewed constants and rules for sending to an employer in the app (T-969, docs/design/T-969.md
 * section 12). They are code, not config, so changing one takes a reviewed change.
 */
import type { TermsMode } from '@autopilot/contracts';

/**
 * For its first 30 days after verification an organisation receives one-click sends only
 * (review condition 2, the `org_new` refusal in `coversSend`).
 */
export const ORG_NEW_DAYS = 30;

/**
 * The first employer-terms version with the automatic-sending and sealing clauses (condition 15).
 * An organisation that has accepted an earlier version, or none, gets one-click sends only.
 */
export const EMPLOYER_TERMS_AUTO_SEND_VERSION = 1;

/**
 * What the terms allow for an in-app job (D4, condition 15): `auto_allowed` only when the organisation
 * accepted a terms version with the automatic-sending clause, otherwise one click (category `terms`).
 * Anything that is not a whole version number counts as not accepted.
 */
export function inAppTermsMode(acceptedTermsVersion: number | null): TermsMode {
  return acceptedTermsVersion !== null &&
    Number.isInteger(acceptedTermsVersion) &&
    acceptedTermsVersion >= EMPLOYER_TERMS_AUTO_SEND_VERSION
    ? 'auto_allowed'
    : 'one_click';
}
