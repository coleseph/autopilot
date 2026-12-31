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

/** The same for the claim actions: a 409 here is a claim rule, not the owner rule. */
export function claimRefusalText(status: number): string {
  switch (status) {
    case 400:
      return 'Enter the company web address, such as acme.com.';
    case 409:
      return 'That cannot be done now: you may already have a claim for this domain, three open claims, or the claim is already verified.';
    case 429:
      return 'Please wait a minute before checking again, or try again tomorrow if you reached the daily limit.';
    default:
      return refusalText(status);
  }
}

/** What each claim state means, in plain words. */
export const CLAIM_STATUS_TEXT = {
  pending: 'Waiting for us to find the record. We check again every few minutes.',
  review: 'We found the record. A person at Autopilot is looking at it.',
  verified: 'Verified. Your organisation can publish jobs.',
  rejected: 'We could not verify this domain. You can file a new claim.',
  disputed: 'Another organisation has also claimed this domain. We are looking into it.',
  lapsed: 'The record is gone, so verification has lapsed. Publish it again and file a new claim.',
  expired: 'This claim ran out before the record was found. File a new claim.',
} as const;

export const CLAIM_FLAG_TEXT = {
  free_mail: 'This is a free mail domain.',
  look_alike: 'The name looks like a well-known company.',
  new_domain: 'The domain is new.',
  no_business_record: 'We found no business record for it.',
  already_claimed: 'Another organisation has claimed it.',
} as const;

/** Refusals of the linked-jobs actions (T-967). */
export function linkedJobsRefusalText(status: number): string {
  switch (status) {
    case 400:
      return 'Check the details and try again.';
    case 403:
      return 'Only an owner can give permission or take it back.';
    case 404:
      return 'That is no longer there.';
    case 409:
      return 'That has already been done, or one of the jobs is already claimed.';
    case 429:
      return 'That limit has been reached for today. Try again tomorrow.';
    default:
      return refusalText(status);
  }
}

export const LINK_STATUS_TEXT = {
  pending: 'Waiting to be read.',
  reading: 'We are reading the page.',
  listing: 'We are reading the job list.',
  listed: 'Found.',
  refused: 'We cannot use this link for your company.',
  failed: 'We could not read this link.',
} as const;

export const DELIVERY_LABEL = {
  in_app: 'In the Autopilot app',
  email: 'By email',
  hiring_system: 'In our hiring system',
} as const;
