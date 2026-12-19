/** Server-side API origin, validated once per use. Unset or malformed means "no API". */
export function apiOrigin(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const raw = env.API_INTERNAL_ORIGIN;
  if (raw === undefined || raw === '') return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username !== '' || url.password !== '' || url.pathname !== '/') return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** The browser-facing origin of this app, from the request's own Host, for the same-origin check. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin === null || host === null) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
