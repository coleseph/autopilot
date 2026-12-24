'use server';

import { signerFor } from '../../../lib/client-assertion.js';
import { renderTraceOf } from '../../../lib/render-trace.js';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { kindFromQuery, sendUnsubscribe, TOKEN_PATTERN } from '../../../lib/notify-api.js';

/**
 * Public. POST only (a server action): a mail client that prefetches the link cannot unsubscribe
 * anyone, because the page itself never acts. The token is not echoed anywhere but the redirect.
 */
export async function unsubscribeAction(form: FormData): Promise<void> {
  const token = form.get('token');
  const kind = kindFromQuery(typeof form.get('k') === 'string' ? (form.get('k') as string) : null);
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) redirect('/u/invalid');
  const incoming = await headers();
  const res = await sendUnsubscribe(
    process.env.API_INTERNAL_ORIGIN,
    token,
    kind,
    undefined,
    signerFor(incoming),
    renderTraceOf(incoming),
  );
  redirect(`/u/${token}?k=${kind}&result=${res}`);
}
