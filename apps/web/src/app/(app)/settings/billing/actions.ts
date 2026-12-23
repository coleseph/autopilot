'use server';

import { redirect } from 'next/navigation';
import { isStripeUrl } from '../../../../lib/billing-view.js';
import { openPortal, startCheckout } from '../../../../lib/billing-api.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { redeemStepUp } from '../../../../lib/step-up.js';
import { startStepUp } from '../../../../lib/support-api.js';

const PAGE = '/settings/billing';

/** Starts Stripe Checkout for the monthly plan. The plan itself follows from Stripe's webhook, never from here. */
export async function checkoutAction(): Promise<void> {
  await requireSession();
  const res = await startCheckout(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  if (!isStripeUrl(res.value)) redirect(`${PAGE}?error=unavailable`);
  redirect(res.value);
}

/** Sends a code to the visitor's authenticator, then shows the code box for opening the portal. */
export async function requestCodeAction(): Promise<void> {
  await requireSession();
  const res = await startStepUp(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?stepup=portal&challenge=${encodeURIComponent(res.value.challengeId)}`);
}

/** Opens the Stripe customer portal. Needs a fresh step-up: the API says so, the page asks, the same form resumes. */
export async function portalAction(form: FormData): Promise<void> {
  await requireSession();
  const deps = await serverDeps();
  const stepUpCookies = await redeemStepUp(form, deps, PAGE);
  const res = await openPortal(deps, stepUpCookies);
  if (!res.ok) {
    if (res.reason === 'step_up_required') redirect(`${PAGE}?stepup=portal`);
    redirect(`${PAGE}?error=${res.reason}`);
  }
  if (!isStripeUrl(res.value)) redirect(`${PAGE}?error=unavailable`);
  redirect(res.value);
}
