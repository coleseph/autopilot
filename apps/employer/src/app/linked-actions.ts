'use server';

/**
 * Server actions for linked jobs (T-967 part 4): paste a link, give or take back permission, claim
 * jobs, answer where applications go. The words of the permission are the server's own, by version;
 * this app only says whether the full description is part of it.
 */
import {
  DELIVERY_CHOICES,
  employerDeliveryChoose,
  employerJobsClaim,
  employerLinksCreate,
  employerPermissionsGrant,
  employerPermissionsWithdraw,
} from '@autopilot/contracts/employer';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { linkedJobsRefusalText } from '../lib/copy.js';
import { employer } from '../lib/server.js';
import type { FormResult } from './actions.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (form: FormData, name: string): string => {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
};
const idOf = (form: FormData, name: string): string | null => {
  const v = text(form, name);
  return ID.test(v) ? v : null;
};
function back(orgId: string, status?: number): never {
  redirect(`/orgs/${orgId}/linked-jobs${status === undefined ? '' : `?refused=${status}`}`);
}

export async function createLinkAction(_prev: FormResult, form: FormData): Promise<FormResult> {
  const orgId = idOf(form, 'orgId');
  const body = employerLinksCreate.body.safeParse({ url: text(form, 'url').trim() });
  if (orgId === null) return { ok: false, message: linkedJobsRefusalText(404) };
  if (!body.success) return { ok: false, message: 'Paste the web address of your careers page.' };
  const res = await employer(employerLinksCreate, { params: { orgId }, body: body.data });
  if (!res.ok) {
    if (res.status === 401) redirect('/sign-in');
    return { ok: false, message: linkedJobsRefusalText(res.status) };
  }
  revalidatePath(`/orgs/${orgId}/linked-jobs`);
  return { ok: true, message: 'Thanks. We will read the page and show what we find here.' };
}

export async function grantPermissionAction(form: FormData): Promise<void> {
  const orgId = idOf(form, 'orgId');
  const companyId = idOf(form, 'companyId');
  if (orgId === null || companyId === null) redirect('/');
  const body = employerPermissionsGrant.body.safeParse({
    companyId,
    showsDescription: form.get('showsDescription') === 'on',
  });
  if (!body.success) back(orgId, 400);
  const res = await employer(employerPermissionsGrant, { params: { orgId }, body: body.data });
  if (!res.ok && res.status === 401) redirect('/sign-in');
  back(orgId, res.ok ? undefined : res.status);
}

export async function withdrawPermissionAction(form: FormData): Promise<void> {
  const orgId = idOf(form, 'orgId');
  const permissionId = idOf(form, 'permissionId');
  if (orgId === null || permissionId === null) redirect('/');
  const res = await employer(employerPermissionsWithdraw, { params: { orgId, permissionId } });
  if (!res.ok && res.status === 401) redirect('/sign-in');
  back(orgId, res.ok ? undefined : res.status);
}

export async function claimJobsAction(form: FormData): Promise<void> {
  const orgId = idOf(form, 'orgId');
  const permissionId = idOf(form, 'permissionId');
  if (orgId === null || permissionId === null) redirect('/');
  const jobIds = form
    .getAll('jobId')
    .filter((v): v is string => typeof v === 'string' && ID.test(v));
  const body = employerJobsClaim.body.safeParse({ jobIds });
  if (!body.success) back(orgId, 400);
  const res = await employer(employerJobsClaim, {
    params: { orgId, permissionId },
    body: body.data,
  });
  if (!res.ok && res.status === 401) redirect('/sign-in');
  back(orgId, res.ok ? undefined : res.status);
}

export async function chooseDeliveryAction(form: FormData): Promise<void> {
  const orgId = idOf(form, 'orgId');
  if (orgId === null) redirect('/');
  const choice = text(form, 'choice');
  const body = employerDeliveryChoose.body.safeParse({ choice });
  if (!body.success || !DELIVERY_CHOICES.includes(body.data.choice)) back(orgId, 400);
  const res = await employer(employerDeliveryChoose, { params: { orgId }, body: body.data });
  if (!res.ok && res.status === 401) redirect('/sign-in');
  back(orgId, res.ok ? undefined : res.status);
}
