'use server';

/** T-962: save or hide a job from All jobs, and the Undo for each. */
import { FAILURE_TEXT } from '@autopilot/app-client/jobs';
import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { applyToRole, markRole } from '../../../../lib/job-search-api.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { requireSession } from '../../../../lib/session.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

const WORDS = {
  saved: { on: 'Saved. It waits in your Saved list.', off: 'Removed from saved.' },
  hidden: {
    on: 'Hidden from search. You can bring it back from your Hidden tab. It can still come up in For you.',
    off: 'Back in your search results.',
  },
} as const;

export async function markRoleAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const roleId = field(form, 'roleId');
  const kind = field(form, 'kind');
  const on = field(form, 'on');
  if (
    !UUID.test(roleId) ||
    (kind !== 'saved' && kind !== 'hidden') ||
    (on !== 'true' && on !== 'false')
  )
    return { ok: false, message: FAILURE_TEXT.invalid };
  const res = await markRole(await serverDeps(), roleId, kind, on === 'true');
  if (!res.ok) return { ok: false, message: FAILURE_TEXT[res.reason] };
  revalidatePath('/jobs');
  return { ok: true, message: WORDS[kind][on === 'true' ? 'on' : 'off'] };
}

const APPLY_WORDS = {
  not_scored:
    'We have not checked this job against your profile yet, so we cannot add it here. Jobs that fit show up under For you.',
  not_offered: 'This job cannot be added from here.',
  role_exists: 'You already have an application for this job, or for another posting of it.',
} as const;

/** Apply from a search result: the same path as adding a job from For you (T-962). */
export async function applyRoleAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const roleId = field(form, 'roleId');
  const profileId = field(form, 'profileId');
  if (!UUID.test(roleId) || !UUID.test(profileId))
    return { ok: false, message: FAILURE_TEXT.invalid };
  const res = await applyToRole(await serverDeps(), profileId, roleId);
  if (!res.ok) return { ok: false, message: FAILURE_TEXT[res.reason] };
  if (!res.value.applied) return { ok: false, message: APPLY_WORDS[res.value.why] };
  revalidatePath('/jobs');
  return {
    ok: true,
    message: res.value.created
      ? 'Added to your applications.'
      : 'This job is already in your applications.',
  };
}
