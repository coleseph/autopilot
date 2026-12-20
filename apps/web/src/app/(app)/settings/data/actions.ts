'use server';

import { redirect } from 'next/navigation';
import {
  cancelDeletion,
  downloadExport,
  requestDeletion,
  requestExport,
} from '../../../../lib/privacy-api.js';
import {
  asDataStepUp,
  isDeleteConfirmed,
  isExportDownloadUrl,
} from '../../../../lib/privacy-view.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { redeemStepUp } from '../../../../lib/step-up.js';
import { startStepUp } from '../../../../lib/support-api.js';

const PAGE = '/settings/data';
const UUID = /^[0-9a-f-]{36}$/i;

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** When the API asks for a step-up, send the visitor back to the prompt for the same action. */
function again(action: string, extra = ''): never {
  redirect(`${PAGE}?stepup=${action}${extra}`);
}

/** Sends a code to the visitor's authenticator, then shows the code box for the named action. */
export async function requestCodeAction(form: FormData): Promise<void> {
  await requireSession();
  const action = asDataStepUp(text(form, 'action'));
  if (action === undefined) redirect(`${PAGE}?error=invalid`);
  const res = await startStepUp(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?stepup=${action}&challenge=${encodeURIComponent(res.value.challengeId)}`);
}

export async function exportAction(form: FormData): Promise<void> {
  await requireSession();
  const deps = await serverDeps();
  const res = await requestExport(deps, await redeemStepUp(form, deps, PAGE));
  if (!res.ok) {
    if (res.reason === 'step_up_required') again('export');
    redirect(`${PAGE}?error=${res.reason}`);
  }
  redirect(`${PAGE}?notice=export_requested`);
}

/** Gets a 10-minute link and sends the browser to it. The link is never stored or shown. */
export async function downloadAction(form: FormData): Promise<void> {
  await requireSession();
  const exportId = text(form, 'exportId');
  if (!UUID.test(exportId)) redirect(`${PAGE}?error=invalid`);
  const deps = await serverDeps();
  const res = await downloadExport(deps, exportId, await redeemStepUp(form, deps, PAGE));
  if (!res.ok) {
    if (res.reason === 'step_up_required') again('download');
    redirect(`${PAGE}?error=${res.reason}`);
  }
  if (!isExportDownloadUrl(res.value, process.env.EXPORTS_DOWNLOAD_HOST))
    redirect(`${PAGE}?error=unavailable`);
  redirect(res.value);
}

/** Starts the 7-day grace period. The visitor must type DELETE; the API still needs a fresh step-up. */
export async function deleteAction(form: FormData): Promise<void> {
  await requireSession();
  if (!isDeleteConfirmed(text(form, 'confirm'))) redirect(`${PAGE}?error=invalid&stepup=delete`);
  const deps = await serverDeps();
  const res = await requestDeletion(deps, await redeemStepUp(form, deps, PAGE));
  if (!res.ok) {
    if (res.reason === 'step_up_required') again('delete');
    redirect(`${PAGE}?error=${res.reason}`);
  }
  redirect(`${PAGE}?notice=deletion_scheduled`);
}

export async function cancelDeletionAction(form: FormData): Promise<void> {
  await requireSession();
  const deps = await serverDeps();
  const res = await cancelDeletion(deps, await redeemStepUp(form, deps, PAGE));
  if (!res.ok) {
    if (res.reason === 'step_up_required') again('cancel_delete');
    redirect(`${PAGE}?error=${res.reason}`);
  }
  redirect(`${PAGE}?notice=deletion_cancelled`);
}
