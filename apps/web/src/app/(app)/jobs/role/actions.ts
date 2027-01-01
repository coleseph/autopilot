'use server';

/** T-962: save or hide a job from All jobs, and the Undo for each. */
import { FAILURE_TEXT } from '@autopilot/app-client/jobs';
import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { markRole } from '../../../../lib/job-search-api.js';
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
    on: 'Hidden from search. You can bring it back from your skipped jobs. It can still come up in For you.',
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
