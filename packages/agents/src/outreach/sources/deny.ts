/**
 * Hosts outreach never touches (T-604 section 5, AC 1). Matched on the registrable suffix, like
 * REAL_EMPLOYER_DOMAINS in ats-core: `linkedin.com` covers `www.linkedin.com` and
 * `media.licdn.com` is covered by `licdn.com`. GitHub is not on this list because it is not a
 * source either: it is refused by the allow rule (only the company's own domain is reachable).
 */
export const OUTREACH_DENY_HOSTS: readonly string[] = [
  'linkedin.com',
  'lnkd.in',
  'licdn.com',
  'indeed.com',
  'glassdoor.com',
];

export function normalizeHost(host: string): string {
  let h = host.trim().toLowerCase();
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

export function isDeniedHost(host: string): boolean {
  const h = normalizeHost(host);
  return OUTREACH_DENY_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
}

/**
 * A company domain we may crawl: a plain DNS name (no scheme, path, port or IP), at least two
 * labels, and not a denied host. Returns the normalised name or null.
 */
export function normalizeCompanyDomain(input: string | null): string | null {
  if (input === null) return null;
  const d = normalizeHost(input);
  if (d.length === 0 || d.length > 253 || !d.includes('.')) return null;
  const labels = d.split('.');
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return null;
    if (label.startsWith('-') || label.endsWith('-')) return null;
    for (const ch of label) {
      const ok = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch === '-';
      if (!ok) return null;
    }
  }
  // An IPv4 literal is four numeric labels; the TLD of a real name is never all digits.
  const tld = labels.at(-1) ?? '';
  if (tld.split('').every((ch) => ch >= '0' && ch <= '9')) return null;
  if (tld.length < 2) return null;
  if (isDeniedHost(d)) return null;
  return d;
}

/** The hosts a crawl of `domain` may reach: the domain and its www form. */
export function allowedHostsFor(domain: string): readonly string[] {
  return [domain, `www.${domain}`];
}
