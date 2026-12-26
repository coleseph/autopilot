/**
 * Evidence rules that need no network (T-966 part 2, docs/design/T-966.md D2 and D9, build condition
 * 3 on #744). E1 is checked strictly here so the routes (part 3) and the verifier use one rule.
 */

/** The text a claimant publishes (DNS TXT value or file line) for a token. */
export const controlValue = (token: string): string => `autopilot-verify=${token}`;

/** Pulls the token out of a published line, or null when the line is not ours. */
export function tokenFromLine(line: string): string | null {
  const m = /^autopilot-verify=([A-Za-z2-7]{20,64})$/.exec(line.trim());
  return m === null ? null : (m[1] ?? null);
}

/** Lower-case A-label form of a host, or null when it is not a valid host name. */
export function toAscii(host: string): string | null {
  const h = host.trim().toLowerCase().replace(/\.$/, '');
  if (h === '' || /[\s/@:?#\\]/.test(h)) return null;
  try {
    const out = new URL(`https://${h}/`).hostname;
    return out === '' ? null : out;
  } catch {
    return null;
  }
}

/**
 * E1: the claimant's e-mail is on the claimed domain. The provider must say the address is
 * verified, both sides are compared as A-labels, and a subdomain counts only on a label boundary
 * (`mail.acme.com` is on `acme.com`, `notacme.com` and `acme.com.evil.io` are not). The claimed
 * domain is already the registrable domain (D1).
 */
export function emailOnDomain(email: string, emailVerified: boolean, claimed: string): boolean {
  if (!emailVerified) return false;
  const at = email.lastIndexOf('@');
  if (at <= 0 || email.indexOf('@') !== at) return false;
  const host = toAscii(email.slice(at + 1));
  const domain = toAscii(claimed);
  if (host === null || domain === null) return false;
  return host === domain || host.endsWith(`.${domain}`);
}
