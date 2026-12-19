/** The review source port and its failure (T-412). Kept apart so the API source and the registry do not import each other. */
import type { ReviewData } from './view.js';

export interface ReviewSource {
  load(applicationId: string): Promise<ReviewData | null>;
  /** Persist an already-validated edit. */
  saveEdit(applicationId: string, data: ReviewData): Promise<void>;
  /** Records the user's approval of the first cover letter for the profile (approveCoverTemplateFor). */
  approveCoverTemplate(applicationId: string): Promise<void>;
  approve(applicationId: string): Promise<void>;
  skip(applicationId: string): Promise<void>;
}

export class ReviewUnavailableError extends Error {
  constructor() {
    super('review source is not available');
  }
}
