'use server';

import { redirect } from 'next/navigation';
import { decideInsight } from '../../../lib/insights-api.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const PAGE = '/insights';
const UUID = /^[0-9a-f-]{36}$/i;

async function decide(form: FormData, decision: 'accept' | 'dismiss'): Promise<void> {
  await requireSession();
  const raw = form.get('insightId');
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!UUID.test(id)) redirect(`${PAGE}?error=invalid`);
  const res = await decideInsight(await serverDeps(), id, decision);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=${decision === 'accept' ? 'accepted' : 'dismissed'}`);
}

/** Records that the visitor took the advice. It changes no setting; the visitor does that themselves. */
export async function acceptAction(form: FormData): Promise<void> {
  await decide(form, 'accept');
}

export async function dismissAction(form: FormData): Promise<void> {
  await decide(form, 'dismiss');
}
