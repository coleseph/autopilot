import type { ApplicationReview, ApplicationSnapshotView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam routes use; tests inject a fake, production uses createApplicationsService. */
export interface ApplicationsService {
  /** RLS-scoped: true only when the application exists and belongs to `userId`. */
  ownsApplication(tx: UserTx, userId: string, applicationId: string): Promise<boolean>;
  /** The submitted snapshot (or null before submit) and the draft history. Never returns answers. */
  snapshot(tx: UserTx, userId: string, applicationId: string): Promise<ApplicationSnapshotView>;
  /** The review screen's data (T-412), or null until the application workflow has written a draft. */
  review(tx: UserTx, userId: string, applicationId: string): Promise<ApplicationReview | null>;
  /** Queue answer preparation (T-408). 'not_ready' outside awaiting_review/manual_prep. */
  prepareAnswers(
    tx: UserTx,
    userId: string,
    applicationId: string,
  ): Promise<'queued' | 'unchanged' | 'not_found' | 'not_ready'>;
}
