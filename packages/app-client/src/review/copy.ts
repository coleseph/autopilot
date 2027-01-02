/**
 * What the review screen says about each decision (T-708, T-704 part 2, T-732), moved from the web
 * review page's actions (T-905) so the phone words every refusal the same way.
 */
import type { ResumeFile, ResumeFileOutcome, ResumeFormat, ReviewOutcome } from './api.js';

export const REVIEW_NOT_FOUND = 'That application could not be found.';

export const REVIEW_OUTCOME_TEXT = {
  draft_changed: 'This draft changed since you opened it. Reload the page and look again.',
  cover_template_pending: 'Approve your first cover letter for this profile first.',
  no_cover_letter: 'This application has no cover letter to approve.',
  state: 'This application has already moved on. Reload the page to see where it is.',
  client_key_reused: 'That request was already used for something else. Reload and try again.',
  send_in_app:
    'This company takes applications inside Autopilot. Open the application again to send it.',
  employer_confirm_needed:
    'This job may be at your current employer. Confirm that you want to approve it, then try again.',
  unavailable: 'Review is not available right now. Nothing was changed.',
} as const;

/** The refusal an edit that fails the local source check gets before anything is sent. */
export const EDIT_NOT_BACKED =
  'That edit was not saved. A line must stay backed by your own facts.';

export const NOT_READY_TO_APPROVE = 'This application is not ready to approve yet.';

/** What each decision says once it went through. */
export const REVIEW_DONE_TEXT = {
  edit: 'Saved. Your edit passed the source check.',
  approve: 'Approved.',
  skip: 'Skipped. You can find it again under Applications.',
  approveCover: 'Cover letter approved. Later letters for this profile will not ask again.',
} as const;

/**
 * T-745: beside a profile's first letter. One press approves the application and this letter as the
 * template that later applications of the profile reuse.
 */
export const FIRST_COVER_NOTE =
  'This is the first cover letter for this profile. Approving below approves it too, and later letters for this profile will reuse it as their template. Editing any part afterwards asks you again.';

/** T-982: shown where the letter would be, when the form has no place for one. */
export const NO_COVER_PLACE_NOTE =
  'This form has no place for a cover letter, so none was written.';

/** Leaving the review with an edit that is not saved (T-745): asked first, on web and phone. */
export const UNSAVED_EDIT_WARNING =
  'You changed a line and have not saved it. Leave without saving?';
export const UNSAVED_EDIT_BLOCK = 'Save or undo your change first.';
export const UNSAVED_EDIT_SHEET_WARNING =
  'You changed this line and have not saved it. Close again to throw the change away, or press Check and save.';

/** After approving on a phone, or at phone width: where to submit (T-732 section 5). */
export const HANDOFF_PHONE =
  "Open Autopilot in Chrome on your computer to submit. It's at the top of your list.";
export const HANDOFF_DESKTOP = 'It will open in the extension for you to submit.';

/** The user-facing refusal for a failed decision, or null when it went through. */
export function refusalText(out: ReviewOutcome): string | null {
  if (out.ok) return null;
  if (out.kind === 'needs_you_open')
    return `Answer the ${String(out.items.length)} question${out.items.length === 1 ? '' : 's'} marked "Needs you" first.`;
  if (out.kind === 'edit_refused')
    return (
      `${EDIT_NOT_BACKED} Problem lines: ` +
      out.issues.map((i) => `${i.path} (${i.code})`).join(', ')
    );
  return REVIEW_OUTCOME_TEXT[out.kind];
}

export const RESUME_TEXT = {
  render_refused:
    'This resume could not be made into a file. A line is too long or has something the file cannot hold. Edit the lines and try again.',
  busy: 'Too many resume downloads just now. Wait a minute and try again.',
  not_found: REVIEW_NOT_FOUND,
  unavailable: 'The resume file is not available right now. Nothing was changed.',
} as const satisfies Record<Extract<ResumeFileOutcome, { ok: false }>['kind'], string>;

/** What each format must be, whatever the API says: the file is saved under our name and type. */
export const RESUME_FILE = {
  pdf: { mime: 'application/pdf', label: 'PDF' },
  docx: {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    label: 'Word',
  },
} as const satisfies Record<ResumeFormat, { mime: string; label: string }>;

/** SHA-256 of some bytes: Web Crypto on web, the platform's digest on the phone. */
export type Sha256 = (bytes: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>;

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Standard base64 to bytes, or null when the text is not base64. Written here because `atob` is not
 * a global the package may assume (globals.d.ts).
 */
export function decodeBase64(text: string): Uint8Array<ArrayBuffer> | null {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(text)) return null;
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const n =
      (B64.indexOf(text.charAt(i)) << 18) |
      (B64.indexOf(text.charAt(i + 1)) << 12) |
      ((Math.max(B64.indexOf(text.charAt(i + 2)), 0) & 63) << 6) |
      (Math.max(B64.indexOf(text.charAt(i + 3)), 0) & 63);
    for (const shift of [16, 8, 0]) if (o < out.length) out[o++] = (n >> shift) & 255;
  }
  return out;
}

/** True when the bytes are the size and SHA-256 the API reported. */
export async function matchesDigest(
  file: Pick<ResumeFile, 'contentBase64' | 'size' | 'sha256'>,
  sha256: Sha256,
): Promise<boolean> {
  const bytes = decodeBase64(file.contentBase64);
  if (bytes === null || bytes.length === 0 || bytes.length !== file.size) return false;
  const digest = await sha256(bytes);
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') === file.sha256;
}
