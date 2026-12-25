'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { answerAiConsent, withdrawAiConsent } from '../../lib/ai-consent-api.js';
import { parseConsentForm, safeReturn } from '../../lib/ai-consent-view.js';
import { requireSession } from '../../lib/session.js';
import { serverDeps } from '../../lib/server-api.js';

/** Allow or Not now, from the onboarding step, the sign-in sheet or Settings. Both are answers. */
export async function answerConsentAction(form: FormData): Promise<void> {
  await requireSession();
  const back = safeReturn(form.get('returnTo'));
  const parsed = parseConsentForm(form.get('answer'), form.get('version'));
  if (parsed === undefined) redirect(`${back}?consent=invalid`);
  const res = await answerAiConsent(await serverDeps(), parsed.answer, parsed.version);
  // A 409 (`stale_disclosure`): the wording changed while the page was open. A rate limit or an
  // outage is a plain failure.
  if (!res.ok) redirect(`${back}?consent=${res.reason === 'invalid' ? 'invalid' : 'failed'}`);
  if (res.value === 'stale') redirect(`${back}?consent=invalid`);
  revalidatePath('/', 'layout');
  redirect(back === '/' ? '/' : `${back}?consent=${parsed.answer}`);
}

export async function withdrawConsentAction(): Promise<void> {
  await requireSession();
  const res = await withdrawAiConsent(await serverDeps());
  if (!res.ok) redirect('/settings/privacy?consent=failed');
  revalidatePath('/', 'layout');
  redirect('/settings/privacy?consent=withdrawn');
}
