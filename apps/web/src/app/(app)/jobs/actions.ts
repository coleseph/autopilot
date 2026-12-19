'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { acceptMatch, skipMatch, type ApiDeps } from '../../../lib/jobs-api.js';
import { parseLane, parseSkipReason } from '../../../lib/jobs-view.js';
import { requireSession } from '../../../lib/session.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function deps(): Promise<ApiDeps> {
  const jar = await cookies();
  return {
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  };
}

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

function target(form: FormData): { matchId: string; back: string } {
  const matchId = field(form, 'matchId');
  const profile = field(form, 'profile');
  if (!UUID.test(matchId) || !UUID.test(profile)) redirect('/jobs?error=invalid');
  return { matchId, back: `/jobs?profile=${profile}&lane=${parseLane(field(form, 'lane'))}` };
}

/** Reserves an application for the match; the API enforces every cap and the cooldown. */
export async function acceptAction(form: FormData): Promise<void> {
  await requireSession();
  const { matchId, back } = target(form);
  const res = await acceptMatch(await deps(), matchId);
  redirect(res.ok ? `${back}&notice=queued` : `${back}&error=${res.reason}`);
}

/** Skips the match with one reason from a closed list. */
export async function skipAction(form: FormData): Promise<void> {
  await requireSession();
  const { matchId, back } = target(form);
  const reason = parseSkipReason(field(form, 'reason'));
  if (reason === undefined) redirect(`${back}&error=invalid`);
  const res = await skipMatch(await deps(), matchId, reason);
  redirect(res.ok ? `${back}&notice=skipped` : `${back}&error=${res.reason}`);
}
