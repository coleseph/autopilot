import { z } from 'zod';
import { ApplicationStateSchema } from '../applications';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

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
  auth: pipelineUser,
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
  auth: applicationOwner,
});
