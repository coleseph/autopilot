/** Puts the cookies of an API answer on the browser, from inside a server action. */
import { cookies } from 'next/headers';
import { parseSetCookie } from './set-cookie.js';

export async function keepApiCookies(headers: readonly string[]): Promise<void> {
  const jar = await cookies();
  for (const raw of headers) {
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
}
