/** The review source port and its failure (T-412, T-708). Kept apart so the API source and the registry do not import each other. */
import type { ReviewData } from './view.js';

/** A refused line: its path, a code and an offset span, never the text (T-708 section 5). */
export interface RefusedIssue {
  readonly path: string;
  readonly code: string;
  readonly span?: { readonly start: number; readonly end: number };
}

/** What a decision came to. Failures the user can act on are values; anything else is `unavailable`. */
export type ReviewOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly kind:
        | 'draft_changed'
        | 'cover_template_pending'
        | 'no_cover_letter'
        | 'state'
        | 'client_key_reused'
        | 'unavailable';
    }
  | { readonly ok: false; readonly kind: 'needs_you_open'; readonly items: readonly string[] }
  | { readonly ok: false; readonly kind: 'edit_refused'; readonly issues: readonly RefusedIssue[] };

export const OK: ReviewOutcome = { ok: true };

export type ResumeFormat = 'pdf' | 'docx';

/** The rendered resume as the API returns it; the bytes are never stored by the web app. */
export interface ResumeFile {
  readonly filename: string;
  readonly mimeType: string;
  readonly sha256: string;
  readonly size: number;
  readonly contentBase64: string;
}

/** `render_refused` is the API's 409 (the draft breaks a render bound), `busy` its 429. */
export type ResumeFileOutcome =
  | { readonly ok: true; readonly file: ResumeFile }
  | {
      readonly ok: false;
      readonly kind: 'render_refused' | 'busy' | 'not_found' | 'unavailable';
    };

export interface ReviewSource {
  load(applicationId: string): Promise<ReviewData | null>;
  /** Persist an edit the server re-checks; `clientKey` is one uuid per intent, reused on retry. */
  saveEdit(applicationId: string, data: ReviewData, clientKey: string): Promise<ReviewOutcome>;
  /** Records the user's approval of the first cover letter for the profile (approveCoverTemplateFor). */
  approveCoverTemplate(applicationId: string): Promise<ReviewOutcome>;
  /** Approves the draft version the user saw (`data.draftVersion`). */
  approve(applicationId: string, draftVersion: number, clientKey: string): Promise<ReviewOutcome>;
  skip(applicationId: string, reason: string, clientKey: string): Promise<ReviewOutcome>;
  /** The tailored resume as a PDF or DOCX file (T-704 part 2). Read only; the API audits the download. */
  resumeFile(applicationId: string, format: ResumeFormat): Promise<ResumeFileOutcome>;
}

export class ReviewUnavailableError extends Error {
  constructor() {
    super('review source is not available');
  }
}
