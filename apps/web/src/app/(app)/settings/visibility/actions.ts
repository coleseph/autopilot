'use server';

import { readBlocks, readFacts, readSeen } from '@autopilot/app-client/visibility';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { renewVisibility, saveVisibility, stopVisibility } from '../../../../lib/visibility-api.js';

const PAGE = '/settings/visibility';

/**
 * Opens visibility, or changes the facts and the block list. The warning must be ticked: the form
 * does not submit without it, and the API refuses a body that lacks the acknowledgement. The form also
 * carries what the page showed; the API refuses the save if the person's state has changed since.
 */
export async function saveVisibilityAction(form: FormData): Promise<void> {
  await requireSession();
  if (form.get('warning') !== 'on') redirect(`${PAGE}?error=invalid`);
  const seen = readSeen(form);
  if (seen === null) redirect(`${PAGE}?error=invalid`);
  const res = await saveVisibility(await serverDeps(), {
    chosenFacts: readFacts(form),
    blocks: readBlocks(form),
    seen,
  });
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  revalidatePath(PAGE);
  // Changed somewhere else: nothing was written, and the page reloads with what is true now.
  redirect(`${PAGE}?visibility=${res.value.changed ? 'changed' : 'saved'}`);
}

/** One tap starts another 60 days. Nothing renews by itself. */
export async function renewVisibilityAction(): Promise<void> {
  await requireSession();
  const res = await renewVisibility(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  revalidatePath(PAGE);
  redirect(`${PAGE}?visibility=renewed`);
}

/** Stop: no confirmation step. The card is gone when the page comes back. */
export async function stopVisibilityAction(): Promise<void> {
  await requireSession();
  const res = await stopVisibility(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  revalidatePath(PAGE);
  redirect(`${PAGE}?visibility=stopped`);
}
