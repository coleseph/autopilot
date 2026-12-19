'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  editStory,
  hideStory,
  regeneratePrepPack,
  type StoryEditBody,
} from '../../../../../lib/prep-api.js';
import { isStage } from '../../../../../lib/prep-view.js';
import { requireSession } from '../../../../../lib/session.js';
import type { SupportApiDeps } from '../../../../../lib/support-api.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABS = new Set(['questions', 'stories', 'gaps', 'ask', 'company']);
const PARTS = ['situation', 'task', 'result'] as const;
const MAX_PART = 1_000;

async function deps(): Promise<SupportApiDeps> {
  const jar = await cookies();
  return {
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  };
}

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

function page(itemId: string, tab: string, q: string): never {
  const t = TABS.has(tab) ? tab : 'questions';
  redirect(`/interviews/${itemId}/prep?tab=${t}&${q}`);
}

export async function regenerateAction(form: FormData): Promise<void> {
  await requireSession();
  const itemId = text(form, 'itemId');
  const stage = text(form, 'stage');
  if (!ID.test(itemId)) redirect('/interviews?error=invalid');
  if (!isStage(stage)) page(itemId, 'questions', 'error=invalid');
  const res = await regeneratePrepPack(await deps(), itemId, stage);
  if (!res.ok) page(itemId, 'questions', `error=${res.reason}`);
  if (res.value !== 'building') page(itemId, 'questions', `error=${res.value}`);
  page(itemId, 'questions', 'notice=rebuilding');
}

/** Saves the user's own words for a story. An empty situation, task or result clears that part. */
export async function editStoryAction(form: FormData): Promise<void> {
  await requireSession();
  const itemId = text(form, 'itemId');
  const storyId = text(form, 'storyId');
  if (!ID.test(itemId) || !ID.test(storyId)) redirect('/interviews?error=invalid');
  const title = text(form, 'title');
  const action = text(form, 'action');
  if (title.length < 3 || title.length > 80 || action === '' || action.length > MAX_PART)
    page(itemId, 'stories', 'error=invalid');
  const body: StoryEditBody = { title, action };
  for (const p of PARTS) {
    const v = text(form, p);
    if (v.length > MAX_PART) page(itemId, 'stories', 'error=invalid');
    body[p] = v === '' ? null : v;
  }
  const res = await editStory(await deps(), storyId, body);
  if (!res.ok) page(itemId, 'stories', `error=${res.reason}`);
  page(itemId, 'stories', 'notice=saved');
}

export async function hideStoryAction(form: FormData): Promise<void> {
  await requireSession();
  const itemId = text(form, 'itemId');
  const storyId = text(form, 'storyId');
  if (!ID.test(itemId) || !ID.test(storyId)) redirect('/interviews?error=invalid');
  const res = await hideStory(await deps(), storyId);
  if (!res.ok) page(itemId, 'stories', `error=${res.reason}`);
  page(itemId, 'stories', 'notice=hidden');
}
