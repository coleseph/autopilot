/** Words for the company page screens (T-951). A reason is a closed code; no address or API text is echoed. */
import type { CompanyPageReason, CompanyPageRequest } from '@autopilot/contracts';
import type { FailureReason } from '../outcome.js';

export const COMPANY_PAGE_REASON_TEXT: Readonly<Record<CompanyPageReason, string>> = {
  limit: 'You have added the most companies you can for now.',
  invalid_url: 'That is not a web address we can read. Use the full https:// address of the page.',
  aggregator:
    'LinkedIn, Indeed and Glassdoor are not added. Paste the company’s own careers page instead.',
  not_a_board:
    'We found no job listings on that page. Paste the page that lists the open jobs, or the company’s Greenhouse, Lever or Ashby board.',
  robots: 'That site asks automated readers to stay out, so we did not add it.',
  unreachable: 'We could not open that page. Check the address and try again later.',
  no_jobs: 'That page has no open jobs right now, so we did not add it. Try again when it does.',
  unsupported:
    'We cannot read that kind of page yet. Try the company’s Greenhouse, Lever or Ashby board.',
};

export const COMPANY_PAGE_FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  signed_out: 'You have been signed out. Sign in again to continue.',
  step_up_required: 'Confirm it is you first, then try again.',
  enroll_factor: 'Set up an authenticator app first.',
  limit_reached: 'You have reached a limit on added pages, so this one was not added.',
  invalid: 'Enter the company name and the full https:// address of its careers page.',
  not_found: 'That page is gone. Reload and try again.',
  unavailable: 'This is not available right now. Try again in a minute.',
};

/** One line saying where a request stands. */
export function companyPageStatus(r: Pick<CompanyPageRequest, 'state' | 'reason'>): string {
  switch (r.state) {
    case 'pending':
      return 'Checking the page. This takes a few minutes.';
    case 'added':
      return 'Added. We will start reading its jobs within the hour.';
    case 'exists':
      return 'We already follow this company’s jobs.';
    case 'rejected':
      return r.reason === null ? 'Not added.' : `Not added. ${COMPANY_PAGE_REASON_TEXT[r.reason]}`;
  }
}
