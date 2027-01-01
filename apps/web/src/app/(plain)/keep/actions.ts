'use server';

import { redirect } from 'next/navigation';
import { keepApiCookies } from '../../../lib/api-cookies.js';
import { claimOffer, discardOffer, sayTitle } from '../../../lib/guest-offer-api.js';
import { claimFromForm } from '../../../lib/keep-view.js';
import { isId } from '../../../lib/profiles-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const PAGE = '/keep';
/** Somebody new goes on setting up; somebody who has a profile goes back to Today. */
const home = (form: FormData) => (form.get('more') === 'yes' ? '/' : '/onboarding');

/** Saves what the page showed as a new profile. Both buttons work without JavaScript. */
export async function keepAction(form: FormData): Promise<void> {
  await requireSession();
  const input = claimFromForm(form);
  if (input === null) redirect(`${PAGE}?error=changed`);
  const res = await claimOffer(await serverDeps(), input);
  if (!res.ok) redirect(`${PAGE}?error=${res.why}`);
  await keepApiCookies(res.setCookies);
  if (res.value.is === 'nothing') redirect(`${home(form)}?kept=nothing`);
  redirect(
    form.get('more') === 'yes'
      ? `/profiles/${res.value.profileId}?notice=created`
      : '/onboarding?kept=saved',
  );
}

export async function discardAction(form: FormData): Promise<void> {
  await requireSession();
  const res = await discardOffer(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.why}`);
  await keepApiCookies(res.setCookies);
  redirect(`${home(form)}?kept=discarded`);
}

/** Picks a title when none was said, which moves the start cookie on. */
export async function pickTitleAction(form: FormData): Promise<void> {
  await requireSession();
  const id = form.get('titleId');
  if (typeof id !== 'string' || !isId(id)) redirect(`${PAGE}?error=title`);
  const res = await sayTitle(await serverDeps(), id);
  if (!res.ok) redirect(`${PAGE}?error=${res.why}`);
  await keepApiCookies(res.setCookies);
  redirect(PAGE);
}
