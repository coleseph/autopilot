/**
 * Employer jobs and their application forms (T-968 part 3, docs/design/T-968.md section 7). Reached
 * only through employer.ts, the one entry the employer app may import (T-965 D11).
 *
 * The employer router takes no query, so a version is read by its id in the path and places are
 * found with a POST body. A refused publish or save answers 400 `invalid_request` with the codes of
 * JOB_ISSUES in `details` (this API has no 422). No text an employer typed is ever echoed there.
 */
import { z } from 'zod';
import { Id, strict } from './common';
import { defineContract, type AuthPolicy } from './route';

const ANY_MEMBER: AuthPolicy = {
  kind: 'org_member',
  audiences: ['employer'],
  roles: ['owner', 'recruiter', 'viewer'],
};
const WRITER: AuthPolicy = {
  kind: 'org_member',
  audiences: ['employer'],
  roles: ['owner', 'recruiter'],
};
const SIGNED_IN: AuthPolicy = { kind: 'employer_authenticated', audiences: ['employer'] };

/** `details[].code` of a refused save, publish or reopen. */
export const JOB_ISSUES = [
  'pay_range_required',
  'description_required',
  'place_required',
  'form_required',
  'unknown_place',
  'closing_date_past',
  'too_many_questions',
  'invalid_question',
  'blocked_question',
  'flag_reason_required',
] as const;
export type JobIssue = (typeof JOB_ISSUES)[number];

/**
 * Why a published job waits for our team (section 5). The first three can never be waved through:
 * the job goes back to the employer to be changed.
 */
export const HOLD_CODES = [
  'blocked_question',
  'flag_without_reason',
  'form_mismatch',
  'near_blocked_question',
  'description_asks_blocked',
  'scam_score',
  'company_name_in_use',
] as const;
export type HoldCode = (typeof HOLD_CODES)[number];
export const HoldCodeSchema = z.enum(HOLD_CODES);
export const UNCLEARABLE_HOLDS: ReadonlySet<HoldCode> = new Set<HoldCode>([
  'blocked_question',
  'flag_without_reason',
  'form_mismatch',
]);

/** Staff decide a held job with one of these (section 5); `staff_decide_held_job` checks the same lists. */
export const HELD_JOB_REASONS = {
  clear: ['question_is_fine', 'text_is_fine', 'not_a_scam', 'company_confirmed'],
  send_back: [
    'refused_question',
    'text_needs_change',
    'looks_like_a_scam',
    'company_not_confirmed',
  ],
} as const;
export type HeldJobDecision = keyof typeof HELD_JOB_REASONS;

/** Why an employer asks a flagged question (section 4): a closed list, and the choice is audited. */
export const FLAG_REASONS = ['required_by_law', 'role_requirement', 'client_requirement'] as const;
export const FlagReason = z.enum(FLAG_REASONS);

const OrgParams = strict({ orgId: Id });
const JobParams = strict({ orgId: Id, jobId: Id });
const VersionParams = strict({ orgId: Id, jobId: Id, versionId: Id });

const Money = z.number().positive().max(9_999_999_999).multipleOf(0.01);
export const PAY_PERIODS = ['hour', 'month', 'year'] as const;
export const EmployerPay = strict({
  min: Money,
  max: Money,
  currency: z.string().regex(/^[A-Z]{3}$/),
  period: z.enum(PAY_PERIODS),
}).refine((p) => p.min <= p.max, { path: ['max'], error: 'max must not be below min' });

/** Where the work is done. Not named a policy: that word is kept out of employer responses (T-969). */
export const WORKPLACES = ['onsite', 'hybrid', 'remote'] as const;

const JobFields = {
  title: z.string().trim().min(1).max(200),
  /** Plain text (D13); shown as text, never as HTML. */
  description: z.string().max(20_000),
  placeIds: z.array(Id).max(50),
  workplace: z.enum(WORKPLACES),
  /** ISO 3166-1 alpha-2; empty on a remote job means anywhere. */
  remoteCountries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(250),
  pay: EmployerPay.nullable(),
  /** The job closes at this moment; null for no closing date. */
  closingAt: z.iso.datetime().nullable(),
};

const QuestionId = z.string().regex(/^[a-z0-9_-]{1,40}$/);
export const CUSTOM_QUESTION_TYPES = [
  'short_text',
  'long_text',
  'single',
  'multi',
  'number',
  'date',
  'file',
] as const;
const LibraryQuestion = strict({
  kind: z.literal('library'),
  id: QuestionId,
  intent: z.string().min(1).max(100),
  required: z.boolean(),
});
const CustomQuestion = strict({
  kind: z.literal('custom'),
  id: QuestionId,
  type: z.enum(CUSTOM_QUESTION_TYPES),
  label: z.string().trim().min(1).max(300),
  help: z.string().trim().max(1000).optional(),
  required: z.boolean(),
  options: z.array(z.string().trim().min(1).max(200)).min(2).max(50).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
});

/** The form being edited. The caps, the library and the register are checked by the server. */
export const EmployerFormDraft = strict({
  libraryVersion: z.int().min(1),
  questions: z.array(z.discriminatedUnion('kind', [LibraryQuestion, CustomQuestion])).max(90),
  /** The fixed voluntary self-ID block (D7), on or off. */
  voluntaryBlock: z.boolean(),
});
export type EmployerFormDraft = z.infer<typeof EmployerFormDraft>;

/** What the register says about one custom question (D5). */
export const QuestionFinding = z.object({
  questionId: z.string(),
  verdict: z.enum(['allow', 'flag', 'block']),
  /** Codes of the blocked-question register. */
  codes: z.array(z.string()),
  /** The library question with the same meaning: candidates' saved answers fit it. */
  useLibrary: z.string().nullable(),
});
export type QuestionFinding = z.infer<typeof QuestionFinding>;

export const JOB_STATUSES = ['draft', 'checking', 'listed', 'held', 'closed'] as const;
export const EmployerPlace = z.object({
  id: Id,
  name: z.string(),
  region: z.string().nullable(),
  country: z.string(),
});
export const EmployerJobSummary = z.object({
  id: Id,
  title: z.string(),
  status: z.enum(JOB_STATUSES),
  closingAt: z.iso.datetime().nullable(),
  closedAt: z.iso.datetime().nullable(),
  /** The number of the live form version, or null when nothing was published. */
  liveVersion: z.int().min(1).nullable(),
  updatedAt: z.iso.datetime(),
});
export const EmployerJob = EmployerJobSummary.extend({
  description: z.string(),
  places: z.array(EmployerPlace),
  workplace: z.enum(WORKPLACES),
  remoteCountries: z.array(z.string()),
  pay: z
    .object({
      min: z.number(),
      max: z.number(),
      currency: z.string(),
      period: z.enum(PAY_PERIODS),
      minAnnual: z.number(),
      maxAnnual: z.number(),
      /** The top is more than twice the bottom: allowed, with a warning (D6). */
      wide: z.boolean(),
    })
    .nullable(),
  /** Why the listing checks held the job: register codes and scam signals. */
  holdCodes: z.array(z.string()),
  form: EmployerFormDraft.nullable(),
  findings: z.array(QuestionFinding),
});
export type EmployerJob = z.infer<typeof EmployerJob>;

export const PreviewQuestion = z.object({
  key: z.string(),
  label: z.string(),
  help: z.string().nullable(),
  answerType: z.string(),
  options: z.array(z.string()),
  required: z.boolean(),
  group: z.enum(['library', 'custom', 'voluntary']),
  /** `from_profile`: a complete profile answers it. `asked`: the candidate is asked. */
  mark: z.enum(['from_profile', 'asked']),
});
const FormVersion = z.object({
  id: Id,
  n: z.int().min(1),
  live: z.boolean(),
  createdAt: z.iso.datetime(),
});

const draftRoute = { requiresVerifiedOrg: false as const }; // an unverified organisation may draft (AC 6)
const ORG = '/v1/employer/orgs/:orgId/jobs';
const JOB = `${ORG}/:jobId`;

export const employerJobsList = defineContract({
  id: 'employer.jobs.list',
  method: 'GET',
  path: ORG,
  params: OrgParams,
  /** Newest first, at most 500. */
  response: z.object({ items: z.array(EmployerJobSummary) }),
  auth: ANY_MEMBER,
  ...draftRoute,
});

export const employerJobsCreate = defineContract({
  id: 'employer.jobs.create',
  method: 'POST',
  path: ORG,
  params: OrgParams,
  body: strict({ title: JobFields.title }),
  response: z.object({ id: Id }),
  auth: WRITER,
  rateLimit: 'employer_job_save',
  ...draftRoute,
});

export const employerJobsGet = defineContract({
  id: 'employer.jobs.get',
  method: 'GET',
  path: JOB,
  params: JobParams,
  response: EmployerJob,
  auth: ANY_MEMBER,
  ...draftRoute,
});

export const employerJobsUpdate = defineContract({
  id: 'employer.jobs.update',
  method: 'PATCH',
  path: JOB,
  params: JobParams,
  body: strict(JobFields).partial(),
  response: EmployerJob,
  auth: WRITER,
  rateLimit: 'employer_job_save',
  ...draftRoute,
});

export const employerJobsForm = defineContract({
  id: 'employer.jobs.form',
  method: 'PUT',
  path: `${JOB}/form`,
  params: JobParams,
  body: EmployerFormDraft,
  response: z.object({ findings: z.array(QuestionFinding) }),
  auth: WRITER,
  rateLimit: 'employer_job_save',
  bodyLimitBytes: 256 * 1024,
  ...draftRoute,
});

export const employerJobsPreview = defineContract({
  id: 'employer.jobs.preview',
  method: 'GET',
  path: `${JOB}/preview`,
  params: JobParams,
  response: z.object({ questions: z.array(PreviewQuestion) }),
  auth: ANY_MEMBER,
  ...draftRoute,
});

export const employerJobsVersions = defineContract({
  id: 'employer.jobs.versions',
  method: 'GET',
  path: `${JOB}/versions`,
  params: JobParams,
  response: z.object({ items: z.array(FormVersion) }),
  auth: ANY_MEMBER,
  ...draftRoute,
});

/** The exact questions candidates saw on one version (AC 3). */
export const employerJobsVersion = defineContract({
  id: 'employer.jobs.version',
  method: 'GET',
  path: `${JOB}/versions/:versionId`,
  params: VersionParams,
  response: FormVersion.extend({ questions: z.array(PreviewQuestion) }),
  auth: ANY_MEMBER,
  ...draftRoute,
});

export const employerJobsPublish = defineContract({
  id: 'employer.jobs.publish',
  method: 'POST',
  path: `${JOB}/publish`,
  params: JobParams,
  body: strict({
    /** One reason for each question the register flags. */
    flagReasons: z.array(strict({ questionId: QuestionId, because: FlagReason })).max(30),
  }),
  /** Never `listed`: the listing worker runs the full checks first (D9). */
  response: z.object({ status: z.enum(['checking', 'listed']), version: z.int().min(1) }),
  auth: WRITER,
  rateLimit: 'employer_publish',
  requiresVerifiedOrg: true,
  requiresOrgKind: ['employer'], // a school or student organisation hosts events, it does not list jobs (T-836)
});

export const employerJobsClose = defineContract({
  id: 'employer.jobs.close',
  method: 'POST',
  path: `${JOB}/close`,
  params: JobParams,
  response: z.object({ status: z.literal('closed') }),
  auth: WRITER,
  rateLimit: 'employer_publish',
  requiresVerifiedOrg: false, // an organisation whose verification lapsed can still take a job down
});

export const employerJobsReopen = defineContract({
  id: 'employer.jobs.reopen',
  method: 'POST',
  path: `${JOB}/reopen`,
  params: JobParams,
  body: strict({ closingAt: JobFields.closingAt }),
  response: z.object({ status: z.enum(['checking', 'held']) }),
  auth: WRITER,
  rateLimit: 'employer_publish',
  requiresVerifiedOrg: true,
  requiresOrgKind: ['employer'], // a school or student organisation hosts events, it does not list jobs (T-836)
});

/** Voluntary answers, as suppressed counts only (D7): a missing cell means fewer than 10. */
export const employerJobsVoluntaryCounts = defineContract({
  id: 'employer.jobs.voluntary_counts',
  method: 'GET',
  path: `${JOB}/self-id-counts`,
  params: JobParams,
  response: z.object({
    asOf: z.iso.datetime().nullable(),
    cells: z.array(
      z.object({ block: z.string(), question: z.string(), answer: z.string(), count: z.int() }),
    ),
  }),
  auth: ANY_MEMBER,
  ...draftRoute,
});

/** What the form builder offers: the fixed library, the voluntary block's wording and the caps. */
export const employerQuestionLibrary = defineContract({
  id: 'employer.question_library',
  method: 'GET',
  path: '/v1/employer/question-library',
  response: z.object({
    version: z.int().min(1),
    questions: z.array(
      z.object({
        intent: z.string(),
        wording: z.string(),
        answerType: z.string(),
        options: z.array(z.string()),
      }),
    ),
    voluntaryBlock: z.object({
      intro: z.string(),
      questions: z.array(z.object({ wording: z.string(), options: z.array(z.string()) })),
    }),
    caps: z.object({ library: z.int(), custom: z.int(), total: z.int() }),
  }),
  auth: SIGNED_IN,
});

export const employerPlacesFind = defineContract({
  id: 'employer.places.find',
  method: 'POST',
  path: '/v1/employer/places/find',
  body: strict({ text: z.string().trim().min(2).max(80) }),
  /** The 20 largest places whose name starts with the text. */
  response: z.object({ items: z.array(EmployerPlace) }),
  auth: SIGNED_IN,
});

export const employerJobRoutes = {
  employerJobsList,
  employerJobsCreate,
  employerJobsGet,
  employerJobsUpdate,
  employerJobsForm,
  employerJobsPreview,
  employerJobsVersions,
  employerJobsVersion,
  employerJobsPublish,
  employerJobsClose,
  employerJobsReopen,
  employerJobsVoluntaryCounts,
  employerQuestionLibrary,
  employerPlacesFind,
} as const;
