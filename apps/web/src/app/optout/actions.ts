'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { signerFor } from '../../lib/client-assertion.js';
import { sendOptOut } from '../../lib/contacts-api.js';

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/** Public. Answers the same for any well-formed address, so the page cannot be used to probe. */
export async function optOutAction(form: FormData): Promise<void> {
  const raw = form.get('email');
  const email = typeof raw === 'string' ? raw.trim() : '';
  if (!EMAIL.test(email) || email.length > 254) redirect('/optout?result=invalid');
  const res = await sendOptOut(
    process.env.API_INTERNAL_ORIGIN,
    email,
    undefined,
    signerFor(await headers()),
  );
  redirect(`/optout?result=${res}`);
}
