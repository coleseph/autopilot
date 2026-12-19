/**
 * Apply URL trust (T-307, TM-DSC-02). A posting's apply link must be https on a known ATS host
 * or on the company's own domain. Matching is by whole labels: `evilgreenhouse.io` is not
 * `greenhouse.io`, and credentials, ports and IP hosts are refused.
 */
export const KNOWN_ATS_DOMAINS: readonly string[] = ['greenhouse.io', 'lever.co', 'ashbyhq.com'];

export type UrlVerdict =
  | { trusted: true; via: 'ats' | 'company' }
  | {
      trusted: false;
      reason: 'unparsable' | 'not_https' | 'credentials' | 'port' | 'ip_host' | 'unknown_host';
    };

const hostMatches = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

export function checkApplyUrl(raw: string, companyDomain?: string | null): UrlVerdict {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { trusted: false, reason: 'unparsable' };
  }
  if (u.protocol !== 'https:') return { trusted: false, reason: 'not_https' };
  if (u.username !== '' || u.password !== '') return { trusted: false, reason: 'credentials' };
  if (u.port !== '') return { trusted: false, reason: 'port' };
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('['))
    return { trusted: false, reason: 'ip_host' };
  if (KNOWN_ATS_DOMAINS.some((d) => hostMatches(host, d))) return { trusted: true, via: 'ats' };
  const own = companyDomain
    ?.toLowerCase()
    .replace(/^www\./, '')
    .trim();
  if (own && /^[a-z0-9.-]+$/.test(own) && hostMatches(host, own))
    return { trusted: true, via: 'company' };
  return { trusted: false, reason: 'unknown_host' };
}
