/**
 * The form of an email address that two accounts are compared by (CO-24, AB-06). Cosmetic variants
 * of one mailbox collapse to one string: case, Unicode compatibility forms, an IDN domain written
 * as Unicode or punycode, a `+tag` on any domain, and dots in a Gmail local part. The result is
 * only ever hashed with a keyed HMAC; it is never stored or logged.
 */
const GMAIL_DOMAINS: ReadonlySet<string> = new Set(['gmail.com', 'googlemail.com']);

export function canonicalEmail(email: string): string | null {
  const text = email.normalize('NFKC').trim().toLowerCase();
  const at = text.lastIndexOf('@');
  if (at < 1 || at === text.length - 1) return null;
  const rawDomain = text.slice(at + 1);
  // The URL parser would also accept a path, port, query or userinfo; an address has none of them.
  if (/[/?#\\:@\s]/.test(rawDomain)) return null;
  let domain: string;
  try {
    // The URL parser punycodes an IDN host and rejects an invalid one.
    domain = new URL(`http://${rawDomain}`).hostname;
  } catch {
    return null;
  }
  if (domain === '' || domain.includes(' ')) return null;
  domain = domain.replace(/\.$/, '');
  if (domain === 'googlemail.com') domain = 'gmail.com';
  let local = text.slice(0, at);
  const plus = local.indexOf('+');
  if (plus >= 0) local = local.slice(0, plus);
  if (GMAIL_DOMAINS.has(domain)) local = local.replaceAll('.', '');
  return local === '' ? null : `${local}@${domain}`;
}
