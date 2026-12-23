'use server';

import { redirect } from 'next/navigation';
import { approveAction, executeAction, rejectAction } from '../../../lib/agents-api.js';
import {
  AGENTS_FAILURE_TEXT,
  DENIAL_TEXT,
  asStepUp,
  isMailto,
  type HandoffState,
} from '../../../lib/agents-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';
import { redeemStepUp } from '../../../lib/step-up.js';
import { startStepUp } from '../../../lib/support-api.js';

const PAGE = '/agents';
const UUID = /^[0-9a-f-]{36}$/i;

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};
const idOf = (form: FormData): string => {
  const id = text(form, 'actionId');
  if (!UUID.test(id)) redirect(`${PAGE}?error=invalid`);
  return id;
};

/** Sends a code to the visitor's authenticator, then shows the code box for the draft being approved. */
export async function requestCodeAction(form: FormData): Promise<void> {
  await requireSession();
  // The prompt's first form carries only `action`, so it names the draft: `approve:<id>`.
  const [name, id = ''] = text(form, 'action').split(':');
  if (asStepUp(name) === undefined || !UUID.test(id)) redirect(`${PAGE}?error=invalid`);
  const res = await startStepUp(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(
    `${PAGE}?stepup=approve&draft=${id}&challenge=${encodeURIComponent(res.value.challengeId)}`,
  );
}

/** Approves one draft. Never bulk, never implied by anything else. The first approval in a session asks for a step-up. */
export async function approveDraftAction(form: FormData): Promise<void> {
  await requireSession();
  const id = idOf(form);
  const deps = await serverDeps();
  const res = await approveAction(deps, id, await redeemStepUp(form, deps, PAGE));
  if (!res.ok) {
    if (res.reason === 'step_up_required') redirect(`${PAGE}?stepup=approve&draft=${id}`);
    redirect(`${PAGE}?error=${res.reason}`);
  }
  if (res.value.denied !== null) redirect(`${PAGE}?denied=${res.value.denied}`);
  redirect(`${PAGE}?notice=approved`);
}

export async function rejectDraftAction(form: FormData): Promise<void> {
  await requireSession();
  const res = await rejectAction(await serverDeps(), idOf(form));
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  if (res.value.denied !== null) redirect(`${PAGE}?denied=${res.value.denied}`);
  redirect(`${PAGE}?notice=rejected`);
}

/**
 * Hands an approved draft back as a `mailto:` link or text to copy. The result is shown in place
 * and never put in a URL: the link carries the full address, which only appears here (AB-14).
 */
export async function executeDraftAction(
  _prev: HandoffState,
  form: FormData,
): Promise<HandoffState> {
  await requireSession();
  const id = text(form, 'actionId');
  if (!UUID.test(id)) return { kind: 'error', message: 'That did not look right. Try again.' };
  const res = await executeAction(await serverDeps(), id);
  if (!res.ok) return { kind: 'error', message: AGENTS_FAILURE_TEXT.unavailable };
  if (res.value.denied !== null) return { kind: 'error', message: DENIAL_TEXT[res.value.denied] };
  const h = res.value.value;
  if (h.channel === 'mailto') {
    return isMailto(h.url)
      ? { kind: 'mailto', url: h.url }
      : { kind: 'error', message: AGENTS_FAILURE_TEXT.unavailable };
  }
  return { kind: 'copy', text: h.text };
}
