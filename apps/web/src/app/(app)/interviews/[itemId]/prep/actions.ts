'use server';

import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import {
  editStory,
  hideStory,
  regeneratePrepPack,
  type StoryEditBody,
} from '../../../../../lib/prep-api.js';
import { ERROR, NOTICE, isStage } from '../../../../../lib/prep-view.js';
import { requireSession } from '../../../../../lib/session.js';
import type { SupportApiDeps } from '../../../../../lib/support-api.js';
import { serverDeps } from '../../../../../lib/server-api.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PARTS = ['situation', 'task', 'result'] as const;
const MAX_PART = 1_000;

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

const done = (itemId: string, notice: string): ActionResult => {
  revalidatePath(`/interviews/${itemId}/prep`);
  return { ok: true, message: NOTICE[notice] ?? 'Done.' };
};

/** Starts a rebuild for a stage. The result shows inline; the page re-reads the pack's status. */
export async function regenerateAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const itemId = text(form, 'itemId');
  const stage = text(form, 'stage');
  if (!ID.test(itemId) || !isStage(stage)) return failed('invalid');
  const res = await regeneratePrepPack(await deps(), itemId, stage);
  if (!res.ok) return failed(res.reason);
  if (res.value !== 'building') return failed(res.value);
  return done(itemId, 'rebuilding');
}

/** Saves the user's own words for a story. An empty situation, task or result clears that part. */
export async function editStoryAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const itemId = text(form, 'itemId');
  const storyId = text(form, 'storyId');
  if (!ID.test(itemId) || !ID.test(storyId)) return failed('invalid');
  const title = text(form, 'title');
  const action = text(form, 'action');
  if (title.length < 3 || title.length > 80 || action === '' || action.length > MAX_PART)
    return failed('invalid');
  const body: StoryEditBody = { title, action };
  for (const p of PARTS) {
    const v = text(form, p);
    if (v.length > MAX_PART) return failed('invalid');
    body[p] = v === '' ? null : v;
  }
  const res = await editStory(await deps(), storyId, body);
  if (!res.ok) return failed(res.reason);
  return done(itemId, 'saved');
}

export async function hideStoryAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const itemId = text(form, 'itemId');
  const storyId = text(form, 'storyId');
  if (!ID.test(itemId) || !ID.test(storyId)) return failed('invalid');
  const res = await hideStory(await deps(), storyId);
  if (!res.ok) return failed(res.reason);
  return done(itemId, 'hidden');
}
