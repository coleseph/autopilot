/** The words of the employer app, in one place so render tests and pages agree. */
import type { OrgRole } from '@autopilot/contracts/employer';

export const ROLE_LABEL: Readonly<Record<OrgRole, string>> = {
  owner: 'Owner',
  recruiter: 'Recruiter',
  viewer: 'Viewer',
};

export const VERIFICATION_LABEL = {
  unverified: 'Not verified',
  pending: 'Verification pending',
  verified: 'Verified',
  rejected: 'Verification refused',
  lapsed: 'Verification lapsed',
} as const;

/** A plain-language result for a refused call; never the API's own text. */
export function refusalText(status: number): string {
  switch (status) {
    case 400:
      return 'Check the details and try again.';
    case 403:
      return 'Only an owner can do that.';
    case 404:
      return 'That is no longer there.';
    case 409:
      return 'An organisation must keep at least one owner.';
    case 429:
      return 'That limit has been reached for today. Try again tomorrow.';
    default:
      return 'Something went wrong. Try again in a moment.';
  }
}
