import type { SendPressInput } from './send-press';
import type {
  SendView,
  ApplicationDetailView,
  ApplicationReceiptView,
  ReviewDraftSaved,
  SkipReason,
  ApplicationReview,
  ApplicationSnapshotView,
  ApplicationsListView,
  ApplicationState,
  ReadyListView,
} from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface ReviewEditInput {
  clientKey: string;
  baseVersion: number;
  resume: ApplicationReview['resume'];
  coverLetter?: { text: string; factIds: string[] };
}

/** The seam routes use; tests inject a fake, production uses createApplicationsService. */
export interface ApplicationsService {
  /** One page of the user's applications, newest first. Throws `InvalidCursorError` on a bad cursor. */
  list(
    tx: UserTx,
    userId: string,
    filter: { cursor?: string; profileId?: string; state?: ApplicationState },
  ): Promise<ApplicationsListView>;
  /** Ready to submit on the user's computer (T-732 §3): oldest approval first, at most 50. */
  ready(tx: UserTx, userId: string): Promise<ReadyListView>;
  /** One application with its timeline and linked emails; null when it is not the user's. */
  detail(tx: UserTx, userId: string, applicationId: string): Promise<ApplicationDetailView | null>;
  /** RLS-scoped: true only when the application exists and belongs to `userId`. */
  ownsApplication(tx: UserTx, userId: string, applicationId: string): Promise<boolean>;
  /** The submitted snapshot (or null before submit) and the draft history. Never returns answers. */
  snapshot(tx: UserTx, userId: string, applicationId: string): Promise<ApplicationSnapshotView>;
  /** The review screen's data (T-412), or null until the application workflow has written a draft. */
  review(tx: UserTx, userId: string, applicationId: string): Promise<ApplicationReview | null>;
  /** T-708: replace the draft with an edit that passed the provenance check; revises an approval. */
  reviewEdit(
    tx: UserTx,
    userId: string,
    applicationId: string,
    input: ReviewEditInput,
  ): Promise<ReviewDraftSaved>;
  /** T-708: approve the profile's cover letter template (idempotent). */
  reviewApproveCover(
    tx: UserTx,
    userId: string,
    applicationId: string,
  ): Promise<{ firstApprovalPending: false }>;
  /** T-708: awaiting_review to approved, for exactly the draft version the user saw. */
  reviewApprove(
    tx: UserTx,
    userId: string,
    applicationId: string,
    input: {
      clientKey: string;
      draftVersion: number;
      approveCoverTemplate?: boolean | undefined;
      confirmEmployer?: boolean | undefined;
    },
  ): Promise<{ state: 'approved'; approvedAt: string }>;
  /**
   * T-1021: the person says they sent it themselves. Opens its own transaction (the snapshot of what
   * was sent needs the person's key first). Throws AppError `conflict` when the state does not allow it.
   */
  markSent(userId: string, applicationId: string): Promise<{ state: 'submitted' }>;
  /** T-1011: what a press of Send would cover, and whether it is offered. */
  sendView(tx: UserTx, userId: string, applicationId: string): Promise<SendView | null>;
  /** T-1011: the person's press of Send for exactly the screen `viewHash` names. */
  sendPress(
    tx: UserTx,
    userId: string,
    applicationId: string,
    input: SendPressInput,
  ): Promise<{ state: 'approved'; pressedAt: string }>;
  /** T-708: leave the pipeline, with a closed reason. */
  reviewSkip(
    tx: UserTx,
    userId: string,
    applicationId: string,
    input: { clientKey: string; reason: SkipReason },
  ): Promise<{ state: 'skipped' }>;
  /** T-969: what the employer received in the app and the days they opened it; null when nothing was sent there. */
  receipt(
    tx: UserTx,
    userId: string,
    applicationId: string,
  ): Promise<ApplicationReceiptView | null>;
  /** T-969: closes the employer's copy and the application together; asking again answers the same. */
  withdraw(
    tx: UserTx,
    userId: string,
    applicationId: string,
  ): Promise<{ state: 'withdrawn'; withdrawnAt: string }>;
  /** Queue answer preparation (T-408). 'not_ready' outside awaiting_review/manual_prep. */
  prepareAnswers(
    tx: UserTx,
    userId: string,
    applicationId: string,
  ): Promise<'queued' | 'unchanged' | 'not_found' | 'not_ready'>;
}
