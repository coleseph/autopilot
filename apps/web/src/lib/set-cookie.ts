/** Parses an API Set-Cookie header so a server action can set it on the browser (next/headers). */
export interface ParsedCookie {
  readonly name: string;
  readonly value: string;
  readonly path: string;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: 'strict' | 'lax' | 'none' | undefined;
  readonly maxAge: number | undefined;
}

export function parseSetCookie(header: string): ParsedCookie | null {
  const [pair, ...attrs] = header.split(';').map((s) => s.trim());
  const eq = (pair ?? '').indexOf('=');
  if (eq <= 0) return null;
  const name = (pair as string).slice(0, eq);
  // Only the app's own cookies may be set from an API response.
  if (!name.startsWith('__Host-ap_')) return null;
  let sameSite: ParsedCookie['sameSite'];
  let maxAge: number | undefined;
  for (const a of attrs) {
    const [k = '', v = ''] = a.split('=');
    switch (k.toLowerCase()) {
      case 'samesite': {
        const s = v.toLowerCase();
        if (s === 'strict' || s === 'lax' || s === 'none') sameSite = s;
        break;
      }
      case 'max-age': {
        const n = Number(v);
        if (Number.isFinite(n)) maxAge = n;
        break;
      }
      default:
    }
  }
  let value = (pair as string).slice(eq + 1);
  try {
    value = decodeURIComponent(value);
  } catch {
    // keep the raw value
  }
  // Every cookie accepted here is a `__Host-` cookie, which a browser only stores when it is Secure
  // and has Path=/. Force that and HttpOnly (the web app only ever reads these on the server), so
  // a loose header from the API can never weaken a session cookie.
  return { name, value, path: '/', httpOnly: true, secure: true, sameSite, maxAge };
}
