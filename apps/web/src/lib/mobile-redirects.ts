/**
 * The phone hand-off's return links, `MOBILE_REDIRECT_URIS` (T-901 T7, T-902). No imports, no
 * crypto and no Buffer, so the boot check runs in every runtime (instrumentation.ts).
 */
const MAX_REDIRECTS = 8;

/**
 * Parses `MOBILE_REDIRECT_URIS` (comma separated) with the API's rules (apps/api/src/config.ts):
 * an exact https URL with no query, fragment or credentials. A malformed entry is dropped, so a
 * typo turns a redirect off rather than widening the list.
 */
export function mobileRedirectAllowlist(raw: string | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  for (const entry of (raw ?? '').split(',')) {
    const u = entry.trim();
    if (u === '' || u.length > 200) continue;
    let p: URL;
    try {
      p = new URL(u);
    } catch {
      continue;
    }
    if (p.protocol !== 'https:' || p.search || p.hash || p.username || p.password) continue;
    if (p.href !== u) continue;
    out.add(u);
    if (out.size === MAX_REDIRECTS) break;
  }
  return out;
}

/**
 * Prod must name its app links or say `none` (mobile off), so a deploy decides it explicitly
 * (T-902). Every entry must parse, so a typo can't quietly leave the list short. Elsewhere unset
 * means off.
 */
export function mobileRedirectBootProblem(
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const raw = (env.MOBILE_REDIRECT_URIS ?? '').trim();
  if (raw === '' || raw === 'none')
    return env.AUTOPILOT_ENV === 'prod' && raw === ''
      ? 'MOBILE_REDIRECT_URIS is required when AUTOPILOT_ENV=prod: the app links, or none'
      : null;
  const entries = raw.split(',').filter((e) => e.trim() !== '');
  return mobileRedirectAllowlist(raw).size === entries.length && entries.length <= MAX_REDIRECTS
    ? null
    : 'MOBILE_REDIRECT_URIS must be exact https URLs with no query, fragment or credentials (at most 8)';
}
