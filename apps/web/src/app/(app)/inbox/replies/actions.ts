'use server';

import { JOB_MAIL_CORRECTIONS, type JobMailCorrection } from '@autopilot/app-client/job-mail';
import { redirect } from 'next/navigation';
import { correctJobMail, releaseJobMail } from '../../../../lib/job-mail-api.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { requireSession } from '../../../../lib/session.js';

const PAGE = '/inbox/replies';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const field = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

const isCorrection = (v: string): v is JobMailCorrection =>
  (JOB_MAIL_CORRECTIONS as readonly string[]).includes(v);

/** "That was wrong": the person picks the right category for one reply. Choosing the old one again undoes it. */
export async function correctAction(form: FormData): Promise<void> {
  await requireSession();
  const id = field(form, 'id');
  const category = field(form, 'category');
  if (!UUID.test(id) || !isCorrection(category)) redirect(`${PAGE}?error=invalid`);
  const res = await correctJobMail(await serverDeps(), id, category);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=${res.value.application}`);
}

/** "Send it to me": one held message, or every held message from one sender's domain shown on the page. */
export async function releaseAction(form: FormData): Promise<void> {
  await requireSession();
  const ids = form
    .getAll('id')
    .filter((v): v is string => typeof v === 'string' && UUID.test(v.trim()))
    .map((v) => v.trim())
    .slice(0, 50);
  if (ids.length === 0) redirect(`${PAGE}?error=invalid`);
  const res = await releaseJobMail(await serverDeps(), ids);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=${res.value.released > 0 ? 'released' : 'none'}`);
}
