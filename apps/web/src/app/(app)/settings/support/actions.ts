'use server';

import { SupportDuration, SupportScope } from '@autopilot/contracts';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  createGrant,
  revokeGrant,
  startStepUp,
  verifyStepUp,
  type SupportApiDeps,
} from '../../../../lib/support-api.js';
import { parseSetCookie } from '../../../../lib/set-cookie.js';
import { requireSession } from '../../../../lib/session.js';

const PAGE = '/settings/support';

async function deps(): Promise<SupportApiDeps> {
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

/** Sends a code to the user's authenticator, then shows the code box. */
export async function requestCodeAction(): Promise<void> {
  await requireSession();
  const res = await startStepUp(await deps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?challenge=${encodeURIComponent(res.value.challengeId)}`);
}

export async function createGrantAction(form: FormData): Promise<void> {
  await requireSession();
  const scopes = SupportScope.array().min(1).safeParse(form.getAll('scopes'));
  const duration = SupportDuration.safeParse(text(form, 'duration'));
  const ticketRef = text(form, 'ticketRef');
  if (
    !scopes.success ||
    !duration.success ||
    (ticketRef !== '' && !/^[A-Za-z0-9-]{1,64}$/.test(ticketRef))
  ) {
    redirect(`${PAGE}?error=invalid`);
  }
  const d = await deps();
  let stepUpCookies = '';
  const challenge = text(form, 'challenge');
  const code = text(form, 'code');
  if (challenge !== '' && /^\d{6}$/.test(code)) {
    const verified = await verifyStepUp(d, challenge, code);
    if (!verified.ok) redirect(`${PAGE}?error=${verified.reason}`);
    const jar = await cookies();
    for (const raw of verified.value.setCookies) {
      const c = parseSetCookie(raw);
      if (c === null) continue;
      jar.set(c.name, c.value, {
        path: c.path,
        httpOnly: c.httpOnly,
        secure: c.secure,
        ...(c.sameSite ? { sameSite: c.sameSite } : {}),
        ...(c.maxAge === undefined ? {} : { maxAge: c.maxAge }),
      });
    }
    stepUpCookies = verified.value.cookieHeader;
  }
  const res = await createGrant(
    d,
    { scopes: scopes.data, duration: duration.data, ...(ticketRef ? { ticketRef } : {}) },
    stepUpCookies,
  );
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=created`);
}

export async function revokeGrantAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'grantId');
  if (!/^[0-9a-f-]{36}$/i.test(id)) redirect(`${PAGE}?error=invalid`);
  const res = await revokeGrant(await deps(), id);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=revoked`);
}
