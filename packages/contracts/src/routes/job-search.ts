import { z } from 'zod';
import { Cursor, Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Search across every job (T-961 part 3, docs/design/T-961.md sections 4 and D5 to D7): one result
 * per role, with every place it was posted. The ranking is the same for everyone unless the person
 * chooses `for_me`. Every string that came from a page is plain text; each consumer escapes it (D10).
 */
const AUTH: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const JOB_SEARCH_SORTS = ['relevant', 'newest', 'pay', 'for_me'] as const;
export const SOURCE_TIERS = [
  'employer_posted',
  'employer_claimed',
  'company_site',
  'job_board',
] as const;
export const REMOTE_TYPES = ['onsite', 'hybrid', 'remote'] as const;
export const SPONSORSHIP = ['stated_yes', 'stated_no', 'unknown'] as const;
export const POSTED_WITHIN_DAYS = [1, 3, 7, 14, 30] as const;
export const RADIUS_KM = { min: 5, max: 300, default: 50 } as const;
/** Paging stops this deep: past it, the person narrows the search (D7). */
export const JOB_SEARCH_MAX_DEPTH = 1_000;
export const JOB_SEARCH_PAGE = { default: 25, max: 50 } as const;
export const JOB_SEARCH_MAX_QUERY_CHARS = 200;

/** A repeated query parameter, a single one included, as a list of at most `max`. */
const list = <T extends z.ZodType>(item: T, max: number) =>
  z
    .preprocess((v) => (v === undefined || Array.isArray(v) ? v : [v]), z.array(item).max(max))
    .optional();

/**
 * `q` is what the person typed and can hold personal details: it is S1, never logged, never sent to
 * a model, and never put in a cursor. `place` and `radiusKm` go together (the service refuses one
 * without the other).
 */
export const JobSearchFilters = {
  q: z
    .string()
    .trim()
    .min(1)
    .max(JOB_SEARCH_MAX_QUERY_CHARS)
    // A control character (a null byte reaches Postgres as an error) is not search text.
    .refine((t) => !Array.from(t).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
    .optional(),
  title: list(Id, 10),
  place: Id.optional(),
  radiusKm: z.coerce.number().int().min(RADIUS_KM.min).max(RADIUS_KM.max).optional(),
  remote: list(z.enum(REMOTE_TYPES), 3),
  remoteCountry: list(z.string().regex(/^[A-Z]{2}$/), 10),
  minPay: z.coerce.number().int().min(0).max(100_000_000).optional(),
  payCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  seniority: list(z.string().regex(/^[a-z_]{1,24}$/), 10),
  company: list(Id, 20),
  tier: list(z.enum(SOURCE_TIERS), 4),
  postedWithin: z.coerce
    .number()
    .refine((n): n is (typeof POSTED_WITHIN_DAYS)[number] =>
      (POSTED_WITHIN_DAYS as readonly number[]).includes(n),
    )
    .optional(),
  sponsorship: z.enum(['stated_yes', 'not_ruled_out']).optional(),
  hideGhost: z.stringbool().optional(),
} as const;

export const JobSearchQuery = strict({
  ...JobSearchFilters,
  sort: z.enum(JOB_SEARCH_SORTS).optional(),
  cursor: Cursor.optional(),
  limit: z.coerce.number().int().min(1).max(JOB_SEARCH_PAGE.max).optional(),
});
export type JobSearchQuery = z.output<typeof JobSearchQuery>;
export type JobSearchFilterInput = z.output<ReturnType<typeof strict<typeof JobSearchFilters>>>;

export const SearchPosting = z.object({
  tier: z.enum(SOURCE_TIERS),
  sourceName: z.string().nullable(),
  /** https only; any other address is not a link, so it is null and the source name stands alone. */
  url: z.url({ protocol: /^https$/ }).nullable(),
  lastSeenAt: z.iso.datetime().nullable(),
});

export const RoleSummary = z.object({
  roleId: Id,
  title: z.string(),
  company: z.object({ id: Id, name: z.string() }).nullable(),
  /** Where the open copies say the job is, at most five. */
  locations: z.array(z.string()),
  remoteType: z.enum(REMOTE_TYPES).nullable(),
  /** Yearly figures the posting itself stated; never a model guess. */
  pay: z
    .object({
      min: z.number().nullable(),
      max: z.number().nullable(),
      currency: z.string().nullable(),
      source: z.enum(['ats', 'text']),
      /** How the posting wrote the pay; min and max are yearly, computed (2,080 hours, 12 months) when not a year. */
      period: z.enum(['year', 'month', 'hour']),
      /** The figures as the posting wrote them, for an hour or a month; null for a yearly figure. */
      original: z.object({ min: z.number(), max: z.number() }).nullable(),
    })
    .nullable(),
  seniority: z.string().nullable(),
  /** The earliest listing over every copy, so a repost never looks new. */
  firstListedAt: z.iso.datetime(),
  sponsorship: z.enum(SPONSORSHIP),
  /** Every open copy, the employer's own first (T-961 D3). */
  postings: z.array(SearchPosting),
});
export type RoleSummary = z.infer<typeof RoleSummary>;

export const JobSearchResult = z.object({
  results: z.array(RoleSummary),
  /** Opaque, signed, and good only for the same search; null on the last page. */
  next: Cursor.nullable(),
});
export type JobSearchResult = z.infer<typeof JobSearchResult>;

export const jobsSearch = defineContract({
  id: 'jobs.search',
  method: 'GET',
  path: '/v1/jobs/search',
  query: JobSearchQuery,
  response: JobSearchResult,
  auth: withMobile(AUTH),
  rateLimit: 'job_search',
});

/** A count stops at 10,000; `capped` says the number is "10,000+" (T-961 D8). */
export const FacetCount = z.object({
  value: z.string(),
  count: z.number().int().min(0),
  capped: z.boolean(),
});
export const JobSearchCounts = z.object({
  facets: z.object({
    seniority: z.array(FacetCount),
    remote: z.array(FacetCount),
    tier: z.array(FacetCount),
    sponsorship: z.array(FacetCount),
  }),
});
export type JobSearchCounts = z.infer<typeof JobSearchCounts>;

export const jobsSearchCounts = defineContract({
  id: 'jobs.searchCounts',
  method: 'GET',
  path: '/v1/jobs/search/counts',
  query: strict(JobSearchFilters),
  response: JobSearchCounts,
  auth: withMobile(AUTH),
  rateLimit: 'job_search',
});

export const RoleDetail = z.object({
  /** The id asked for. */
  roleId: Id,
  /** The role it stands for now: itself, or its survivor after a merge. */
  resolvedRoleId: Id,
  open: z.boolean(),
  /** Null once the role has closed. */
  role: RoleSummary.nullable(),
});
export type RoleDetail = z.infer<typeof RoleDetail>;

export const rolesGet = defineContract({
  id: 'roles.get',
  method: 'GET',
  path: '/v1/roles/:roleId',
  params: strict({ roleId: Id }),
  response: RoleDetail,
  auth: withMobile(AUTH),
  rateLimit: 'job_search',
});

/** Who asks, and the RLS-scoped transaction the read runs in (an opaque handle, like the other services). */
export interface JobSearchCaller {
  readonly userId: string;
  readonly tx: object;
}

/**
 * The one interface the routes depend on (D9). The Postgres implementation lives behind it; a move
 * to OpenSearch changes the implementation, not the routes. `counts` joins it with part 4.
 */
export interface JobSearchPort {
  search(input: JobSearchQuery, caller: JobSearchCaller): Promise<JobSearchResult>;
  role(roleId: string, caller: JobSearchCaller): Promise<RoleDetail | null>;
  counts(input: JobSearchFilterInput, caller: JobSearchCaller): Promise<JobSearchCounts>;
}
