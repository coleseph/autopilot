/**
 * The step-up half of a settings action (T-723 AC 2). A form that needs a recent "it is me" check
 * carries the challenge id and the six-digit code; this verifies them, sets the API's step-up
 * cookies on the browser and returns the cookie header to use for the one call that follows.
 * Without a code the action simply calls the API: when the API answers `step_up_required` the
 * action sends the visitor back with `?stepup=<action>`, which shows the code box, and the visitor
 * submits the same action again (resume). No step-up decision is made here; the API decides.
 */
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { parseSetCookie } from './set-cookie.js';
import { verifyStepUp, type SupportApiDeps } from './support-api.js';

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** Redeems the form's code, if it carries one. Redirects to `page?error=...` on a bad code. */
export async function redeemStepUp(
  form: FormData,
  deps: SupportApiDeps,
  page: string,
): Promise<string> {
  const challenge = text(form, 'challenge');
  const code = text(form, 'code');
  if (challenge === '' || !/^\d{6}$/.test(code)) return '';
  const verified = await verifyStepUp(deps, challenge, code);
  if (!verified.ok) redirect(`${page}?error=${verified.reason}`);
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
  return verified.value.cookieHeader;
}
