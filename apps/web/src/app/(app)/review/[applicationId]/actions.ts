'use server';

import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { requireSession } from '../../../../lib/session.js';
import { getReviewSource } from '../../../../review/source.js';
import type {
  ResumeFileOutcome,
  ResumeFormat,
  ReviewOutcome,
} from '../../../../review/source-types.js';
import { applyEdit, buildReviewView } from '../../../../review/view.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

const NOT_FOUND = 'That application could not be found.';
const fail = (message: string): ActionResult => ({ ok: false, summary: [message] });
const done = (id: string, message: string): ActionResult => {
  revalidatePath(`/review/${id}`);
  return { ok: true, message };
};

const OUTCOME_TEXT = {
  draft_changed: 'This draft changed since you opened it. Reload the page and look again.',
  cover_template_pending: 'Approve your first cover letter for this profile first.',
  no_cover_letter: 'This application has no cover letter to approve.',
  state: 'This application has already moved on. Reload the page to see where it is.',
  client_key_reused: 'That request was already used for something else. Reload and try again.',
  unavailable: 'Review is not available right now. Nothing was changed.',
} as const;

/** One uuid per intent, from the form so a retry of the same click is the same decision. */
function clientKeyOf(form: FormData): string {
  const k = field(form, 'clientKey');
  return UUID.test(k) ? k : crypto.randomUUID();
}

/** The user-facing refusal for a failed decision, or null when it went through. */
function refusal(out: ReviewOutcome): ActionResult | null {
  if (out.ok) return null;
  if (out.kind === 'needs_you_open')
    return fail(
      `Answer the ${String(out.items.length)} question${out.items.length === 1 ? '' : 's'} marked "Needs you" first.`,
    );
  if (out.kind === 'edit_refused')
    return fail(
      'That edit was not saved. A line must stay backed by your own facts. Problem lines: ' +
        out.issues.map((i) => `${i.path} (${i.code})`).join(', '),
    );
  return fail(OUTCOME_TEXT[out.kind]);
}

/** The draft version the user was looking at (a hidden field), or null when absent or malformed. */
function seenVersion(form: FormData): number | null {
  const n = Number(field(form, 'draftVersion'));
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** The application id from the form, or null when it is not a uuid (nothing is read or written). */
function idOf(form: FormData): string | null {
  const id = field(form, 'applicationId');
  return UUID.test(id) ? id : null;
}

/** Re-checks the edited line with the provenance validator; saves only if nothing blocks. */
export async function editBulletAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data) return fail(NOT_FOUND);
  const result = applyEdit(data, field(form, 'path'), field(form, 'text'));
  if (!result.ok)
    return fail('That edit was not saved. A line must stay backed by your own facts.');
  const seen = seenVersion(form);
  if (seen === null) return fail(OUTCOME_TEXT.draft_changed);
  const out = await source.saveEdit(id, { ...result.data, draftVersion: seen }, clientKeyOf(form));
  const refused = refusal(out);
  if (refused) return refused;
  return done(id, 'Saved. Your edit passed the source check.');
}

export async function approveAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data) return fail(NOT_FOUND);
  // Server-side gate: the disabled button is not the control (T-403 AC 1, first cover letter).
  if (!buildReviewView(data).canApprove)
    return fail('This application is not ready to approve yet.');
  const seen = seenVersion(form);
  if (seen === null) return fail(OUTCOME_TEXT.draft_changed);
  const out = await source.approve(id, seen, clientKeyOf(form));
  const refused = refusal(out);
  if (refused) return refused;
  // The where-to-submit copy is the page's width-only success note (T-732 §5).
  return done(id, 'Approved.');
}

export async function skipAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  const out = await getReviewSource().skip(id, field(form, 'reason'), clientKeyOf(form));
  const refused = refusal(out);
  if (refused) return refused;
  return done(id, 'Skipped. You can find it again under Applications.');
}

/** Records approval of the first cover letter for the profile; Approve stays off until then. */
export async function approveCoverAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data?.coverLetter) return fail(NOT_FOUND);
  const refused = refusal(await source.approveCoverTemplate(id));
  if (refused) return refused;
  return done(id, 'Cover letter approved. Later letters for this profile will not ask again.');
}

const RESUME_TEXT = {
  render_refused:
    'This resume could not be made into a file. A line is too long or has something the file cannot hold. Edit the lines and try again.',
  busy: 'Too many resume downloads just now. Wait a minute and try again.',
  not_found: NOT_FOUND,
  unavailable: 'The resume file is not available right now. Nothing was changed.',
} as const satisfies Record<Extract<ResumeFileOutcome, { ok: false }>['kind'], string>;

/** What each format must be, whatever the API says: the file is saved under our name and type. */
const RESUME_FILE = {
  pdf: { mime: 'application/pdf', label: 'PDF' },
  docx: {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    label: 'Word',
  },
} as const satisfies Record<ResumeFormat, { mime: string; label: string }>;

/** True when the bytes are the size and SHA-256 the API reported (Web Crypto, no node import). */
async function matchesDigest(file: { contentBase64: string; size: number; sha256: string }) {
  const bytes = Uint8Array.from(atob(file.contentBase64), (c) => c.charCodeAt(0));
  if (bytes.length === 0 || bytes.length !== file.size) return false;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') === file.sha256;
}

function formatOf(form: FormData): ResumeFormat | null {
  const f = field(form, 'format');
  return f === 'pdf' || f === 'docx' ? f : null;
}

/**
 * Downloads the tailored resume as a PDF or Word file. The API renders it from the stored draft
 * (the same lines the user is reviewing), audits the download and rate-limits it; its two refusals
 * (a draft that breaks a render bound, a busy renderer) show inline. The bytes are checked against
 * the API's digest and saved by the browser under our own file name; nothing is stored here.
 */
export async function downloadResumeAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  const format = formatOf(form);
  if (id === null || format === null) return fail(NOT_FOUND);
  const out = await getReviewSource().resumeFile(id, format);
  if (!out.ok) return fail(RESUME_TEXT[out.kind]);
  const { file } = out;
  if (!(await matchesDigest(file))) return fail(RESUME_TEXT.unavailable);
  const { mime, label } = RESUME_FILE[format];
  return {
    ok: true,
    message: `Your resume is downloading as a ${label} file.`,
    download: { filename: `resume.${format}`, mimeType: mime, contentBase64: file.contentBase64 },
  };
}
