import { z } from 'zod';
import { ApplicationStateSchema } from '../applications';
import { Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Application snapshots and artifact history (T-411). The snapshot is what was submitted: the
 * resume and cover letter by content hash, the form schema version and a digest of the answers.
 * The answers themselves stay encrypted at rest and are not returned here (they may hold S3 values).
 */
const applicationOwner: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'application',
  idParam: 'applicationId',
};

const ArtifactOut = z.object({
  id: Id,
  kind: z.enum(['resume', 'cover_letter']),
  contentSha256: z.string().regex(/^[0-9a-f]{64}$/),
  factIds: z.array(Id),
  promptVersion: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

export const ApplicationSnapshotView = z.object({
  applicationId: Id,
  /** Null until the application is submitted. */
  snapshot: z
    .object({
      id: Id,
      submittedAt: z.iso.datetime().nullable(),
      resumeArtifactId: Id.nullable(),
      coverArtifactId: Id.nullable(),
      formSchemaId: Id.nullable(),
      answersDigest: z.string(),
    })
    .nullable(),
  /** Every draft recorded for the application, oldest first. */
  artifacts: z.array(ArtifactOut),
});
export type ApplicationSnapshotView = z.infer<typeof ApplicationSnapshotView>;

export const applicationsSnapshot = defineContract({
  id: 'applications.snapshot',
  method: 'GET',
  path: '/v1/applications/:applicationId/snapshot',
  params: strict({ applicationId: Id }),
  response: ApplicationSnapshotView,
  auth: applicationOwner,
});

/**
 * Prepare an application's answers again (T-408 part 3a-2), for example after the user added a
 * missing answer. Only in `awaiting_review` or `manual_prep`; anything else is a 409. Asking twice
 * with nothing changed queues nothing (`unchanged`).
 */
export const applicationsPrepareAnswers = defineContract({
  id: 'applications.prepare_answers',
  method: 'POST',
  path: '/v1/applications/:applicationId/answers/prepare',
  params: strict({ applicationId: Id }),
  response: z.object({ result: z.enum(['queued', 'unchanged']) }),
  auth: applicationOwner,
});

/**
 * The pipeline (T-707, doc 07 Applications and Today): the user's applications newest-updated first,
 * keyset-paginated at 50 a page, filtered by profile and state, and one application with its timeline
 * and linked emails. Nothing here carries an answer, a self-ID value or an email subject or body: the
 * fields are titles, state names, scores and classifier labels only.
 */
const pipelineUser: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const APPLICATION_PAGE_SIZE = 50;

const Lane = z.enum(['auto', 'one_tap', 'manual']);

export const ApplicationListItem = z.object({
  id: Id,
  title: z.string(),
  company: z.string(),
  /** The profile's name; empty when the profile was deleted. */
  profile: z.string(),
  state: ApplicationStateSchema,
  lane: Lane.nullable(),
  updatedAt: z.iso.datetime(),
  /** 0 to 100, from the match score; null before matching finishes. */
  strength: z.number().int().min(0).max(100).nullable(),
  /**
   * Approved in One-tap with an approval that still covers every fill input: ready to submit on
   * the user's computer (T-732 §2). Defaults to false for older servers.
   */
  ready: z.boolean().default(false),
  /**
   * The person told us they sent it and no site confirmed it (T-754 D17): shown as "sent, you told
   * me". Defaults to false for older servers.
   */
  sentReported: z.boolean().default(false),
});
export type ApplicationListItem = z.infer<typeof ApplicationListItem>;

export const ApplicationsListView = z.object({
  items: z.array(ApplicationListItem).max(APPLICATION_PAGE_SIZE),
  /** Opaque. Null on the last page. */
  nextCursor: z.string().nullable(),
  /** All applications matching the filters, not only this page. */
  total: z.number().int().min(0),
});
export type ApplicationsListView = z.infer<typeof ApplicationsListView>;

export const applicationsList = defineContract({
  id: 'applications.list',
  method: 'GET',
  path: '/v1/applications',
  query: strict({
    cursor: z.string().min(1).max(200).optional(),
    profileId: Id.optional(),
    state: ApplicationStateSchema.optional(),
  }),
  response: ApplicationsListView,
  auth: withMobile(pipelineUser),
});

export const READY_LIST_CAP = 50;

/**
 * One application ready to submit on the user's computer (T-732 §3). `applyUrl` is read from the
 * posting row and checked again against the API's ATS adapters; it is null (with `ats`) when it
 * is not a supported posting, and the client then says to open it from the web app.
 */
export const ReadyItem = z.object({
  applicationId: Id,
  title: z.string(),
  company: z.string(),
  applyUrl: z.url({ protocol: /^https?$/ }).nullable(),
  ats: z.enum(['greenhouse', 'lever', 'ashby']).nullable(),
  approvedAt: z.iso.datetime(),
});
export type ReadyItem = z.infer<typeof ReadyItem>;

export const ReadyListView = z.object({ items: z.array(ReadyItem).max(READY_LIST_CAP) });
export type ReadyListView = z.infer<typeof ReadyListView>;

/**
 * The ready list, oldest approval first (T-732 §3). For the web Applications screen and the paired
 * extension's side panel. A read of the user's own list: no answers, no audit row.
 */
export const applicationsReady = defineContract({
  id: 'applications.ready',
  method: 'GET',
  path: '/v1/applications/ready',
  response: ReadyListView,
  auth: withMobile({ kind: 'authenticated', audiences: ['web', 'extension'] }),
});

export const STRENGTH_PART_KEYS = [
  'requirementCoverage',
  'seniorityFit',
  'compFit',
  'locationFit',
  'recency',
  'rerank',
] as const;

export const ApplicationDetailView = ApplicationListItem.extend({
  strengthParts: z.array(
    z.object({ key: z.enum(STRENGTH_PART_KEYS), score: z.number().int().min(0).max(100) }),
  ),
  timeline: z.array(
    z.object({
      at: z.iso.datetime(),
      fromState: ApplicationStateSchema.nullable(),
      toState: ApplicationStateSchema,
      actor: z.enum(['user', 'agent', 'system']),
    }),
  ),
  /**
   * CO-16: the posting is under review, so it cannot be filled or approved. A flag only: no score,
   * signal or posting text. The page shows a banner and the fill refuses with `posting_flagged`.
   */
  postingUnderReview: z.boolean(),
  /** T-969: sent to an employer in the app, so `applications.receipt` has an answer. */
  hasReceipt: z.boolean().optional(),
  /**
   * T-1014: the person chose an address whose replies we see, but this form carries their plain one.
   * The page says where the replies go. Defaults to false for older servers.
   */
  repliesToInbox: z.boolean().default(false),
  /** Classifier label and date only: never a subject, sender or body (S2). */
  emails: z.array(
    z.object({ id: Id, category: z.string().nullable(), receivedAt: z.iso.datetime().nullable() }),
  ),
});
export type ApplicationDetailView = z.infer<typeof ApplicationDetailView>;

export const applicationsDetail = defineContract({
  id: 'applications.detail',
  method: 'GET',
  path: '/v1/applications/:applicationId',
  params: strict({ applicationId: Id }),
  response: ApplicationDetailView,
  auth: withMobile(applicationOwner),
});

/**
 * The Manual-lane copy sheet (T-732 §3, §4): the posting link and the prepared answers as text,
 * for a user who submits on the employer's site by hand. Only in `manual_prep`, or in review after
 * an automatic attempt was handed back to the person (T-759 AC 4); anything else is a 409. S3 answers come back hidden, with no value: the only way to read one is
 * `applications.copySheetField`, one field per request, behind step-up.
 */
const CopySheetRow = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    fieldId: Id,
    label: z.string(),
    value: z.string(),
  }),
  /** An S3 answer: label only. */
  z.object({
    kind: z.literal('hidden'),
    fieldId: Id,
    label: z.string(),
    intentKey: z.string().nullable(),
  }),
  /** A resume or other file the user uploads on the site themselves. */
  z.object({ kind: z.literal('file'), fieldId: Id, label: z.string(), name: z.string() }),
  /** Still needs the user's answer before it can be copied. */
  z.object({ kind: z.literal('needs_you'), fieldId: Id, label: z.string() }),
]);

export const CopySheetView = z.object({
  applicationId: Id,
  title: z.string(),
  company: z.string(),
  /** The employer's posting, opened in a new tab; null when the job has no link. */
  postingUrl: z.url({ protocol: /^https?$/ }).nullable(),
  rows: z.array(CopySheetRow),
});
export type CopySheetView = z.infer<typeof CopySheetView>;

export const applicationsCopySheet = defineContract({
  id: 'applications.copySheet',
  method: 'GET',
  path: '/v1/applications/:applicationId/copy-sheet',
  params: strict({ applicationId: Id }),
  response: CopySheetView,
  auth: withMobile(applicationOwner),
  // T-1014: the person's address for replies is sealed with their key, and KMS is I/O.
  externalIo: true,
});

/**
 * One S3 answer of the copy sheet, decrypted for its owner (T-732 §4). Web only, step-up, the
 * fail-closed `auth` rate class and the shared hourly reveal budget; each read is audited
 * `answers.s3.view` in the transaction that reads it. The value goes only into this response.
 */
export const applicationsCopySheetField = defineContract({
  id: 'applications.copySheetField',
  method: 'GET',
  path: '/v1/applications/:applicationId/copy-sheet/:fieldId',
  params: strict({ applicationId: Id, fieldId: Id }),
  response: z.object({ fieldId: Id, value: z.string() }),
  auth: withMobile(applicationOwner),
  stepUp: true,
  externalIo: true,
  rateLimit: 'auth',
});
