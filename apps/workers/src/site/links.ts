/**
 * Outbound link checks for generated sites (T-605, AB-11, TM-SIT-01). A link is rendered only if it is
 * https, carries no credentials, points at a normal hostname (no IP literal, no internal name, no
 * punycode lookalike) and is not on the malicious-URL list. A link that fails is dropped from the
 * site and reported, never rendered as text with an href.
 */
export type LinkVerdict =
  | { ok: true; url: string }
  | {
      ok: false;
      reason:
        | 'invalid'
        | 'not_https'
        | 'credentials'
        | 'ip_literal'
        | 'internal_host'
        | 'lookalike_host'
        | 'blocked';
    };

/** Safe-Browsing-style lookup. The default is a host list; production wires a real feed behind it. */
export interface LinkScanner {
  isMalicious(hostname: string, url: string): boolean | Promise<boolean>;
}

export function createHostBlocklist(hosts: Iterable<string>): LinkScanner {
  const blocked = new Set([...hosts].map((h) => h.toLowerCase()));
  return {
    isMalicious(hostname) {
      const parts = hostname.toLowerCase().split('.');
      // a blocked domain also blocks every subdomain of it
      for (let i = 0; i < parts.length - 1; i += 1) {
        if (blocked.has(parts.slice(i).join('.'))) return true;
      }
      return false;
    },
  };
}

const INTERNAL_SUFFIXES = ['.internal', '.local', '.localhost', '.lan', '.corp', '.home'];

export async function checkLink(raw: string, scanner: LinkScanner): Promise<LinkVerdict> {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'not_https' };
  if (u.username !== '' || u.password !== '') return { ok: false, reason: 'credentials' };
  const host = u.hostname.toLowerCase();
  if (host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || /^\d+$/.test(host)) {
    return { ok: false, reason: 'ip_literal' };
  }
  if (
    !host.includes('.') ||
    host === 'localhost' ||
    INTERNAL_SUFFIXES.some((s) => host.endsWith(s))
  ) {
    return { ok: false, reason: 'internal_host' };
  }
  // Lookalike domains hide behind punycode (xn--) labels; user sites do not need them.
  if (host.split('.').some((label) => label.startsWith('xn--'))) {
    return { ok: false, reason: 'lookalike_host' };
  }
  if (await scanner.isMalicious(host, u.href)) return { ok: false, reason: 'blocked' };
  return { ok: true, url: u.href };
}
