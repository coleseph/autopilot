'use server';

import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { requireSession } from '../../../../lib/session.js';
import { getReviewSource } from '../../../../review/source.js';
import {
  EDIT_NOT_BACKED,
  NOT_READY_TO_APPROVE,
  RESUME_FILE,
  RESUME_TEXT,
  REVIEW_DONE_TEXT,
  REVIEW_NOT_FOUND as NOT_FOUND,
  REVIEW_OUTCOME_TEXT as OUTCOME_TEXT,
  SEND_OUTCOME_TEXT,
  SEND_TEXT,
  sendModel,
  SEND_CLOSED,
  SEND_UNKNOWN,
  SENT,
  matchesDigest,
  refusalText,
  sendRefusalText,
} from '@autopilot/app-client/review';
import type { ResumeFormat, ReviewOutcome } from '../../../../review/source-types.js';
import { applyEdit, buildReviewView } from '../../../../review/view.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

const fail = (message: string): ActionResult => ({ ok: false, summary: [message] });
const done = (id: string, message: string): ActionResult => {
  revalidatePath(`/review/${id}`);
  return { ok: true, message };
};

/** One uuid per intent, from the form so a retry of the same click is the same decision. */
function clientKeyOf(form: FormData): string {
  const k = field(form, 'clientKey');
  return UUID.test(k) ? k : crypto.randomUUID();
}

/** The user-facing refusal for a failed decision, or null when it went through. */
function refusal(out: ReviewOutcome): ActionResult | null {
  const text = refusalText(out);
  return text === null ? null : fail(text);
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
  if (!result.ok) return fail(EDIT_NOT_BACKED);
  const seen = seenVersion(form);
  if (seen === null) return fail(OUTCOME_TEXT.draft_changed);
  const out = await source.saveEdit(id, { ...result.data, draftVersion: seen }, clientKeyOf(form));
  const refused = refusal(out);
  if (refused) return refused;
  return done(id, REVIEW_DONE_TEXT.edit);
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
  if (!buildReviewView(data).canApprove) return fail(NOT_READY_TO_APPROVE);
  const seen = seenVersion(form);
  if (seen === null) return fail(OUTCOME_TEXT.draft_changed);
  const confirmed = field(form, 'confirmEmployer') === 'yes';
  // T-998 AC 9: a job at the excluded employer is approved by hand only after the confirmation.
  if (data.atExcludedEmployer === true && !confirmed)
    return fail(OUTCOME_TEXT.employer_confirm_needed);
  const out = await source.approve(
    id,
    seen,
    clientKeyOf(form),
    data.coverLetter?.firstApprovalPending === true,
    confirmed,
  );
  const refused = refusal(out);
  if (refused) return refused;
  // The where-to-submit copy is the page's width-only success note (T-732 §5).
  return done(id, REVIEW_DONE_TEXT.approve);
}

/**
 * T-1011: the person's press of Send. The statements agreed to are the boxes ticked in this form
 * and nothing else; the server gate below is the control, not the disabled button. The press names
 * the screen by its hash, so anything that changed since the page was rendered sends nothing.
 */
export async function sendAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data) return fail(NOT_FOUND);
  const offer = await source.sendOffer(id);
  if (offer === null) return fail(SEND_OUTCOME_TEXT.unavailable);
  const agreed = form.getAll('agree').filter((v): v is string => typeof v === 'string');
  const model = sendModel(offer, agreed, buildReviewView(data).canApprove);
  if (!model.offered) return fail(SEND_OUTCOME_TEXT.not_offered);
  // The page the person saw, by the hidden fields: another screen than the one now current is refused here.
  if (field(form, 'viewHash') !== offer.viewHash || seenVersion(form) !== offer.draftVersion)
    return fail(SEND_OUTCOME_TEXT.view_changed);
  if (!model.canSend) return fail(model.blocker ?? SEND_OUTCOME_TEXT.statement_not_agreed);
  const out = await source.send(
    id,
    offer,
    agreed,
    clientKeyOf(form),
    data.coverLetter?.firstApprovalPending === true,
  );
  if (!out.ok) return fail(SEND_OUTCOME_TEXT[out.kind]);
  return done(id, SEND_TEXT.done);
}

/** Approves and sends to an employer in the app: one press, on exactly what was on screen (T-969). */
export async function sendInAppAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data) return fail(NOT_FOUND);
  const { send } = buildReviewView(data);
  if (send === null) return fail(SEND_CLOSED);
  // A repeat of a press that went through reaches the API, which answers it with the first send.
  if (send.waiting && send.blocker !== null) return fail(send.blocker);
  const seen = seenVersion(form);
  const formVersionId = field(form, 'formVersionId');
  if (seen === null || !UUID.test(formVersionId)) return fail(OUTCOME_TEXT.draft_changed);
  const confirmEmployer = field(form, 'confirmEmployer') === 'yes';
  // T-998 AC 9, as for Approve: a job at the excluded employer goes out only after the confirmation.
  if (data.atExcludedEmployer === true && !confirmEmployer)
    return fail(sendRefusalText('employer_confirm_needed'));
  const out = await source.sendInApp({
    applicationId: id,
    draftVersion: seen,
    formVersionId,
    clientKey: clientKeyOf(form),
    withCoverTemplate: data.coverLetter?.firstApprovalPending === true,
    confirmEmployer,
  });
  if (out === null) return fail(SEND_UNKNOWN);
  if (!out.ok) return fail(sendRefusalText(out.kind));
  revalidatePath(`/applications/${id}`);
  return done(id, SENT);
}

export async function skipAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  const out = await getReviewSource().skip(id, field(form, 'reason'), clientKeyOf(form));
  const refused = refusal(out);
  if (refused) return refused;
  return done(id, REVIEW_DONE_TEXT.skip);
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
  return done(id, REVIEW_DONE_TEXT.approveCover);
}

/** SHA-256 with Web Crypto (no node import). */
async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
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
  if (!(await matchesDigest(file, sha256))) return fail(RESUME_TEXT.unavailable);
  const { mime, label } = RESUME_FILE[format];
  return {
    ok: true,
    message: `Your resume is downloading as a ${label} file.`,
    download: { filename: `resume.${format}`, mimeType: mime, contentBase64: file.contentBase64 },
  };
}
