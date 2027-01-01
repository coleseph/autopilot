'use server';

import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import {
  acceptMatch,
  reportJob,
  reportSponsorship,
  saveMatch,
  skipMatch,
  unskipMatch,
  type ApiDeps,
} from '../../../lib/jobs-api.js';
import {
  FAILURE_TEXT,
  parseReportNote,
  parseReportReason,
  parseSkipReason,
} from '../../../lib/jobs-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function deps(): Promise<ApiDeps> {
  return await serverDeps();
}

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

const INVALID: ActionResult = { ok: false, message: FAILURE_TEXT.invalid };

/**
 * Reserves an application for the match; the API enforces every cap and the cooldown. The result
 * shows beside the button and as a toast, and the list is re-read so the card leaves it: no
 * redirect, so the scroll position stays.
 */
export async function acceptAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const matchId = field(form, 'matchId');
  if (!UUID.test(matchId)) return INVALID;
  const res = await acceptMatch(await deps(), matchId);
  if (!res.ok) return { ok: false, message: FAILURE_TEXT[res.reason] };
  revalidatePath('/jobs');
  return { ok: true, message: 'Added to your applications.' };
}

/** Skips the match with one reason from a closed list. */
export async function skipAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const matchId = field(form, 'matchId');
  const reason = parseSkipReason(field(form, 'reason'));
  if (!UUID.test(matchId) || reason === undefined) return INVALID;
  const res = await skipMatch(await deps(), matchId, reason);
  if (!res.ok) return { ok: false, message: FAILURE_TEXT[res.reason] };
  revalidatePath('/jobs');
  return {
    ok: true,
    message: 'Skipped. You can bring it back from the Skipped tab for 30 days.',
  };
}

/**
 * Reports a posting as a scam or otherwise bad (CO-16, TM-DSC-02). The API hides it for this user,
 * counts it once per user and flags it for review when enough people report it; the reason is a
 * closed list and the note is the user's own words, at most 500 characters.
 */
export async function reportAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const jobId = field(form, 'jobId');
  const reason = parseReportReason(field(form, 'reason'));
  const note = parseReportNote(form.get('note'));
  if (!UUID.test(jobId) || reason === undefined || note === null) return INVALID;
  const res = await reportJob(await deps(), jobId, reason, note);
  if (!res.ok) return { ok: false, message: FAILURE_TEXT[res.reason] };
  revalidatePath('/jobs');
  return { ok: true, message: 'Reported. We hid this posting from your feed.' };
}

/** T-852: keeps a job for later, or removes it from the saved list. */
export async function saveAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const matchId = field(form, 'matchId');
  const saved = field(form, 'saved');
  if (!UUID.test(matchId) || (saved !== 'true' && saved !== 'false')) return INVALID;
  const res = await saveMatch(await deps(), matchId, saved === 'true');
  if (!res.ok) return { ok: false, message: FAILURE_TEXT[res.reason] };
  revalidatePath('/jobs');
  return { ok: true, message: saved === 'true' ? 'Saved for later.' : 'Removed from saved.' };
}

/** T-852: brings back a job skipped in the last 30 days. */
export async function unskipAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const matchId = field(form, 'matchId');
  if (!UUID.test(matchId)) return INVALID;
  const res = await unskipMatch(await deps(), matchId);
  if (!res.ok) return { ok: false, message: FAILURE_TEXT[res.reason] };
  revalidatePath('/jobs');
  return { ok: true, message: 'Back in your matches.' };
}

/** T-855 AC 2: "this company is not that employer". The pair is hidden for everybody until it is checked. */
export async function reportSponsorshipAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const company = field(form, 'company');
  const employerId = field(form, 'employerId');
  if (company === '' || company.length > 200 || employerId === '' || employerId.length > 300)
    return INVALID;
  const res = await reportSponsorship(await deps(), company, employerId);
  if (!res.ok) return { ok: false, message: FAILURE_TEXT[res.reason] };
  revalidatePath('/jobs');
  return { ok: true, message: 'Thanks. We hid this until it is checked.' };
}
