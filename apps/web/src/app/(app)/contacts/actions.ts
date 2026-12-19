'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { addContact, markContactSuppressed, type ApiDeps } from '../../../lib/contacts-api.js';
import { requireSession } from '../../../lib/session.js';

const PAGE = '/contacts';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

async function deps(): Promise<ApiDeps> {
  const jar = await cookies();
  return {
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  };
}

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** Adds a person the user knows, with the address the user typed. */
export async function addContactAction(form: FormData): Promise<void> {
  await requireSession();
  const name = text(form, 'name').slice(0, 200);
  const email = text(form, 'email');
  const roleTitle = text(form, 'roleTitle').slice(0, 200);
  if (name === '' || !EMAIL.test(email) || email.length > 254) redirect(`${PAGE}?error=invalid`);
  const res = await addContact(await deps(), { name, email, roleTitle });
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=${res.value}`);
}

/** "They asked not to be contacted": suppresses the address for everyone, permanently. */
export async function markSuppressedAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'contactId');
  if (!ID.test(id)) redirect(`${PAGE}?error=invalid`);
  const res = await markContactSuppressed(await deps(), id);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=marked`);
}
