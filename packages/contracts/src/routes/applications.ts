import { z } from 'zod';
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
