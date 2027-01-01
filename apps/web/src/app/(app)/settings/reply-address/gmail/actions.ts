'use server';

import { redirect } from 'next/navigation';
import {
  sendMailSetupTest,
  showMailSetupCode,
  startMailSetup,
} from '../../../../../lib/job-mail-api.js';
import { serverDeps } from '../../../../../lib/server-api.js';
import { requireSession } from '../../../../../lib/session.js';

const PAGE = '/settings/reply-address/gmail';

/** What the person sees after pressing "Show the code". The code is in no URL and no cookie. */
export type CodeState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'code'; readonly code: string }
  | { readonly kind: 'none' };

/** Opens a set-up for 30 minutes. An earlier one ends. */
export async function startAction(): Promise<void> {
  await requireSession();
  const res = await startMailSetup(await serverDeps());
  redirect(res.ok ? PAGE : `${PAGE}?error=${res.reason}`);
}

/** Shows Gmail's confirmation code, once (ADR-0043). It is never entered for the person. */
export async function showCodeAction(): Promise<CodeState> {
  await requireSession();
  const res = await showMailSetupCode(await serverDeps());
  return res.ok ? { kind: 'code', code: res.value.code } : { kind: 'none' };
}

/** "Send a test": one message to the +jobs address. Reload the page to see whether it came back. */
export async function testAction(): Promise<void> {
  await requireSession();
  const res = await sendMailSetupTest(await serverDeps());
  redirect(res.ok ? PAGE : `${PAGE}?error=${res.reason}`);
}
