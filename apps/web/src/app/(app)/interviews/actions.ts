'use server';

import { INTERVIEW_KIND_IDS } from '@autopilot/contracts';
import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import {
  dismissInterview,
  linkInterviewItem,
  scheduleInterview,
  setInterviewKindOf,
  thankYouSent,
} from '../../../lib/interviews-api.js';
import { ERROR, NOTICE, toIso } from '../../../lib/interviews-view.js';
import { requireSession } from '../../../lib/session.js';
import type { SupportApiDeps } from '../../../lib/support-api.js';
import { serverDeps } from '../../../lib/server-api.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function deps(): Promise<SupportApiDeps> {
  return await serverDeps();
}

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

const failed = (reason: string): ActionResult => ({
  ok: false,
  message: (Object.hasOwn(ERROR, reason) ? ERROR[reason] : ERROR.unavailable) ?? '',
});

/**
 * Schedules, marks a thank-you sent, or removes one interview item. The result shows inline and as
 * a toast, and the queue is re-read, so there is no redirect and the scroll position stays.
 */
export async function interviewAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const itemId = text(form, 'itemId');
  const action = text(form, 'action');
  if (!ID.test(itemId)) return failed('invalid');
  const d = await deps();
  let res;
  if (action === 'schedule') {
    const at = toIso(text(form, 'when'), text(form, 'offset'));
    if (at === null) return failed('invalid');
    res = await scheduleInterview(d, itemId, at);
  } else if (action === 'link') {
    const applicationId = text(form, 'applicationId');
    if (!ID.test(applicationId)) return failed('invalid');
    res = await linkInterviewItem(d, itemId, applicationId);
  } else if (action === 'kind') {
    const kind = INTERVIEW_KIND_IDS.find((k) => k === text(form, 'kind'));
    if (kind === undefined) return failed('invalid');
    res = await setInterviewKindOf(d, itemId, kind);
  } else if (action === 'thank_you') res = await thankYouSent(d, itemId);
  else if (action === 'dismiss') res = await dismissInterview(d, itemId);
  else return failed('invalid');
  if (!res.ok) return failed(res.reason);
  revalidatePath('/interviews');
  revalidatePath(`/interviews/${itemId}`);
  return {
    ok: true,
    message: Object.hasOwn(NOTICE, action) ? (NOTICE[action] ?? 'Done.') : 'Done.',
  };
}
