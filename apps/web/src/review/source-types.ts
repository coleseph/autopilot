/** The review source port and its failure (T-412, T-708). Kept apart so the API source and the registry do not import each other. */
import type {
  ResumeFileOutcome,
  ResumeFormat,
  ReviewData,
  ReviewOutcome,
  InAppSendOutcome,
  InAppSendPress,
} from '@autopilot/app-client/review';

export {
  OK,
  type RefusedIssue,
  type ResumeFile,
  type ResumeFileOutcome,
  type ResumeFormat,
  type ReviewOutcome,
} from '@autopilot/app-client/review';

export interface ReviewSource {
  load(applicationId: string): Promise<ReviewData | null>;
  /** Persist an edit the server re-checks; `clientKey` is one uuid per intent, reused on retry. */
  saveEdit(applicationId: string, data: ReviewData, clientKey: string): Promise<ReviewOutcome>;
  /** Records the user's approval of the first cover letter for the profile (approveCoverTemplateFor). */
  approveCoverTemplate(applicationId: string): Promise<ReviewOutcome>;
  /** Approves the draft version the user saw (`data.draftVersion`). */
  approve(
    applicationId: string,
    draftVersion: number,
    clientKey: string,
    withCoverTemplate?: boolean,
    /** T-998 AC 9: the person confirmed approving a job at their excluded employer. */
    confirmEmployer?: boolean,
  ): Promise<ReviewOutcome>;
  /** Approves and sends to an employer in the app (T-969). Null: no answer, so it may have gone out. */
  sendInApp(press: InAppSendPress): Promise<InAppSendOutcome | null>;
  skip(applicationId: string, reason: string, clientKey: string): Promise<ReviewOutcome>;
  /** The tailored resume as a PDF or DOCX file (T-704 part 2). Read only; the API audits the download. */
  resumeFile(applicationId: string, format: ResumeFormat): Promise<ResumeFileOutcome>;
}

export class ReviewUnavailableError extends Error {
  constructor() {
    super('review source is not available');
  }
}
