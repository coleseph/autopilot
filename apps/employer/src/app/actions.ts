'use server';

/**
 * Server actions of the employer app. Each one validates its form with the contract's own body
 * schema, calls the employer API from the server (cookies and CSRF in lib/api.ts), and either
 * redirects or returns a plain-language result. Next checks the Origin of every action request.
 */
import {
  employerClaimsCheck,
  employerClaimsCreate,
  employerClaimsWithdraw,
  employerInvitationsAccept,
  employerInvitationsCreate,
  employerInvitationsRevoke,
  employerMembersRemove,
  employerMembersUpdate,
  employerOrgsCreate,
} from '@autopilot/contracts/employer';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { claimRefusalText, refusalText } from '../lib/copy.js';
import { employer } from '../lib/server.js';

export interface FormResult {
  readonly ok: boolean;
  readonly message?: string;
  /** Shown once, straight after an invitation is created (D8). Never stored by this app. */
  readonly token?: string;
}

const text = (form: FormData, name: string): string => {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
};

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (form: FormData, name: string): string | null => {
  const v = text(form, name);
  return ID.test(v) ? v : null;
};

function signedOut(status: number): void {
  if (status === 401) redirect('/sign-in');
}

export async function createOrgAction(_prev: FormResult, form: FormData): Promise<FormResult> {
  const body = employerOrgsCreate.body.safeParse({ name: text(form, 'name') });
  if (!body.success) return { ok: false, message: 'Enter a name of up to 200 characters.' };
  const res = await employer(employerOrgsCreate, { body: body.data });
  if (!res.ok) {
    signedOut(res.status);
    return { ok: false, message: refusalText(res.status) };
  }
  redirect(`/orgs/${res.value.id}/members`);
}

export async function updateRoleAction(form: FormData): Promise<void> {
  const orgId = idOf(form, 'orgId');
  const memberId = idOf(form, 'memberId');
  const body = employerMembersUpdate.body.safeParse({ role: text(form, 'role') });
  if (orgId === null || memberId === null || !body.success) redirect('/');
  const res = await employer(employerMembersUpdate, {
    params: { orgId, memberId },
    body: body.data,
  });
  if (!res.ok) signedOut(res.status);
  redirect(`/orgs/${orgId}/members${res.ok ? '' : `?refused=${res.status}`}`);
}

export async function removeMemberAction(form: FormData): Promise<void> {
  const orgId = idOf(form, 'orgId');
  const memberId = idOf(form, 'memberId');
  if (orgId === null || memberId === null) redirect('/');
  const res = await employer(employerMembersRemove, { params: { orgId, memberId } });
  if (!res.ok) signedOut(res.status);
  redirect(`/orgs/${orgId}/members${res.ok ? '' : `?refused=${res.status}`}`);
}

export async function createInvitationAction(
  _prev: FormResult,
  form: FormData,
): Promise<FormResult> {
  const orgId = idOf(form, 'orgId');
  const body = employerInvitationsCreate.body.safeParse({
    email: text(form, 'email').trim(),
    role: text(form, 'role'),
  });
  if (orgId === null) return { ok: false, message: refusalText(404) };
  if (!body.success) return { ok: false, message: 'Enter an email address and a role.' };
  const res = await employer(employerInvitationsCreate, { params: { orgId }, body: body.data });
  if (!res.ok) {
    signedOut(res.status);
    return { ok: false, message: refusalText(res.status) };
  }
  revalidatePath(`/orgs/${orgId}/invitations`);
  return {
    ok: true,
    message: 'Invitation created. Copy the code now: it is shown only once.',
    token: res.value.token,
  };
}

export async function revokeInvitationAction(form: FormData): Promise<void> {
  const orgId = idOf(form, 'orgId');
  const invitationId = idOf(form, 'invitationId');
  if (orgId === null || invitationId === null) redirect('/');
  const res = await employer(employerInvitationsRevoke, { params: { orgId, invitationId } });
  if (!res.ok) signedOut(res.status);
  redirect(`/orgs/${orgId}/invitations${res.ok ? '' : `?refused=${res.status}`}`);
}

export async function acceptInvitationAction(
  _prev: FormResult,
  form: FormData,
): Promise<FormResult> {
  const body = employerInvitationsAccept.body.safeParse({ token: text(form, 'token').trim() });
  // One answer for a malformed, unknown, expired or used code (D8).
  const refused = { ok: false, message: 'That invitation code is not valid.' } as const;
  if (!body.success) return refused;
  const res = await employer(employerInvitationsAccept, { body: body.data });
  if (!res.ok) {
    signedOut(res.status);
    return res.status === 404 || res.status === 400
      ? refused
      : { ok: false, message: refusalText(res.status) };
  }
  redirect(`/orgs/${res.value.orgId}/members`);
}

export async function createClaimAction(_prev: FormResult, form: FormData): Promise<FormResult> {
  const orgId = idOf(form, 'orgId');
  const body = employerClaimsCreate.body.safeParse({
    domain: text(form, 'domain').trim(),
    method: text(form, 'method'),
  });
  if (orgId === null) return { ok: false, message: refusalText(404) };
  if (!body.success) return { ok: false, message: claimRefusalText(400) };
  const res = await employer(employerClaimsCreate, { params: { orgId }, body: body.data });
  if (!res.ok) {
    signedOut(res.status);
    return { ok: false, message: claimRefusalText(res.status) };
  }
  revalidatePath(`/orgs/${orgId}/verification`);
  return {
    ok: true,
    message: `Publish this at: ${res.value.instructions.where}. It is shown only once; copy it now.`,
    token: res.value.instructions.value,
  };
}

async function claimStep(
  form: FormData,
  call: typeof employerClaimsCheck | typeof employerClaimsWithdraw,
): Promise<void> {
  const orgId = idOf(form, 'orgId');
  const claimId = idOf(form, 'claimId');
  if (orgId === null || claimId === null) redirect('/');
  const res = await employer(call, { params: { orgId, claimId } });
  if (!res.ok) signedOut(res.status);
  redirect(`/orgs/${orgId}/verification${res.ok ? '' : `?refused=${res.status}`}`);
}

export async function checkClaimAction(form: FormData): Promise<void> {
  await claimStep(form, employerClaimsCheck);
}

export async function withdrawClaimAction(form: FormData): Promise<void> {
  await claimStep(form, employerClaimsWithdraw);
}
