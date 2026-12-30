import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/**
 * A company careers page a user adds (T-951). The API never fetches the page: it records the request
 * and the workers check it on their own fetch stack (SSRF guard, robots, per-host budget). A board
 * joins the crawl only after it lists a job. Candidate routes only.
 */
const AUTH: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const COMPANY_PAGE_STATES = ['pending', 'added', 'exists', 'rejected'] as const;
export const CompanyPageState = z.enum(COMPANY_PAGE_STATES);

/**
 * Why a page was refused. `unreachable` covers a private or blocked address on purpose, so the answer
 * never tells a user whether an internal host exists.
 */
export const COMPANY_PAGE_REASONS = [
  'limit',
  'invalid_url',
  'aggregator',
  'not_a_board',
  'robots',
  'unreachable',
  'no_jobs',
  'unsupported',
] as const;
export const CompanyPageReason = z.enum(COMPANY_PAGE_REASONS);
export type CompanyPageReason = z.infer<typeof CompanyPageReason>;

export const COMPANY_PAGE_URL_MAX = 2000;
export const MAX_PENDING_COMPANY_PAGES = 5;
/** Pages a user may have waiting or already added (T-951 build condition 1). */
export const MAX_COMPANY_PAGES = 25;

export const CompanyPageInput = strict({
  company: z.string().trim().min(1).max(200),
  url: z.string().trim().min(1).max(COMPANY_PAGE_URL_MAX),
});

export const CompanyPageRequest = z.object({
  id: Id,
  company: z.string(),
  url: z.string(),
  state: CompanyPageState,
  reason: CompanyPageReason.nullable(),
  createdAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
});
export type CompanyPageRequest = z.infer<typeof CompanyPageRequest>;

export const CompanyPageList = z.object({ requests: z.array(CompanyPageRequest).max(50) });
export type CompanyPageList = z.infer<typeof CompanyPageList>;

export const companyPagesList = defineContract({
  id: 'companyPages.list',
  method: 'GET',
  path: '/v1/company-pages',
  response: CompanyPageList,
  auth: AUTH,
});

/**
 * Records a request (202 in spirit: the answer is `pending` until a worker has looked). Refused at
 * once, without a row, when the address is not https or names LinkedIn, Indeed or Glassdoor
 * (`rejected` with the reason), and with a `rate_limited` error while the user has pending requests.
 */
export const companyPagesCreate = defineContract({
  id: 'companyPages.create',
  method: 'POST',
  path: '/v1/company-pages',
  body: CompanyPageInput,
  response: CompanyPageRequest,
  auth: AUTH,
  rateLimit: 'company_pages',
});
