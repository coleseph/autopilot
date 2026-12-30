/**
 * Registrable domains for employer verification (T-966 D1, build condition 3 on #744).
 *
 * The unit a claim proves is the registrable domain (eTLD+1 from the Public Suffix List, private
 * suffixes such as github.io included, so `github.io` itself is never claimable while
 * `acme.github.io` is), lower case, in IDNA A-label form. A host is "on" a domain only at a label
 * boundary: `mail.acme.com` is on `acme.com`, `evilacme.com` is not.
 */
import { domainToASCII } from 'node:url';
import { getDomain } from 'tldts';

const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

function normalise(input: string): string | null {
  const host = input.trim().toLowerCase().replace(/\.$/, '');
  if (host === '' || host.length > 253) return null;
  const ascii = domainToASCII(host);
  if (ascii === '') return null;
  const labels = ascii.split('.');
  return labels.length >= 2 && labels.every((l) => l.length <= 63 && LABEL.test(l)) ? ascii : null;
}

/** The registrable domain of a host, or null for an IP address, a bare public suffix or junk. */
export function registrableDomain(input: string): string | null {
  const ascii = normalise(input);
  if (ascii === null) return null;
  const domain = getDomain(ascii, { allowPrivateDomains: true, validateHostname: true });
  return domain === null ? null : domain.toLowerCase();
}

/** True when `host` is `domain` or a subdomain of it, matched on whole labels after IDNA. */
export function hostOnDomain(host: string, domain: string): boolean {
  const h = normalise(host);
  const d = normalise(domain);
  if (h === null || d === null) return false;
  return h === d || h.endsWith(`.${d}`);
}
