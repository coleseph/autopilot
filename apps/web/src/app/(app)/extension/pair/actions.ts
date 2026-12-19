'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  approvedRedirect,
  declinedRedirect,
  pairExtension,
  parsePairRequest,
  redirectAllowlist,
  type PairRequest,
} from '../../../../lib/extension-pair.js';
import { parseSetCookie } from '../../../../lib/set-cookie.js';
import { requireSession } from '../../../../lib/session.js';
import { startStepUp, verifyStepUp, type SupportApiDeps } from '../../../../lib/support-api.js';

const PAGE = '/extension/pair';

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

/** Re-checks the request from the form against the allowlist; never trusts the earlier render. */
function requestFrom(form: FormData): PairRequest {
  const parsed = parsePairRequest(
    {
      redirect_uri: text(form, 'redirect_uri'),
      code_challenge: text(form, 'code_challenge'),
      state: text(form, 'state'),
    },
    redirectAllowlist(process.env.EXTENSION_REDIRECT_URIS),
  );
  if (!parsed.ok) redirect(`${PAGE}?error=${parsed.reason}`);
  return parsed.request;
}

function backTo(req: PairRequest, extra: Record<string, string>): string {
  const q = new URLSearchParams({
    redirect_uri: req.redirectUri,
    code_challenge: req.codeChallenge,
    state: req.state,
    ...extra,
  });
  return `${PAGE}?${q.toString()}`;
}

export async function requestPairCodeAction(form: FormData): Promise<void> {
  await requireSession();
  const req = requestFrom(form);
  const res = await startStepUp(await deps());
  if (!res.ok) redirect(backTo(req, { error: res.reason }));
  redirect(backTo(req, { challenge: res.value.challengeId }));
}

export async function approvePairAction(form: FormData): Promise<void> {
  await requireSession();
  const req = requestFrom(form);
  const label = text(form, 'deviceLabel').slice(0, 80) || 'Browser extension';
  const d = await deps();
  let stepUpCookies = '';
  const challenge = text(form, 'challenge');
  const code = text(form, 'code');
  if (challenge !== '' && /^\d{6}$/.test(code)) {
    const verified = await verifyStepUp(d, challenge, code);
    if (!verified.ok) redirect(backTo(req, { error: verified.reason }));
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
  const res = await pairExtension(
    d,
    { codeChallenge: req.codeChallenge, deviceLabel: label },
    stepUpCookies,
  );
  if (!res.ok) redirect(backTo(req, { error: res.reason }));
  redirect(approvedRedirect(req, res.value.code));
}

export async function declinePairAction(form: FormData): Promise<void> {
  await requireSession();
  redirect(declinedRedirect(requestFrom(form)));
}
