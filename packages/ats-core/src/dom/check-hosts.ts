/**
 * Where the known bot checks load from (ADR-0034, Security's ruling of 2027-01-01, finding 1a).
 *
 * The challenge detectors read the page: frames, markers and field names. A check whose script
 * never loaded can leave none of those, so the page would read as having no check. A caller that
 * blocks or loses a request to one of these addresses must treat the page as unclassified and
 * stop: blocking a check is not the same as the page having none.
 *
 * Only the vendor's name leaves this function: never the URL, its path or its query.
 */
export type CheckVendor = 'recaptcha' | 'hcaptcha' | 'turnstile' | 'captcha';

const under = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

/** Google serves other things from these hosts: only the reCAPTCHA path counts. */
const RECAPTCHA_PATH_HOSTS = ['google.com', 'gstatic.com'] as const;
const VENDOR_DOMAINS: readonly [CheckVendor, string][] = [
  ['recaptcha', 'recaptcha.net'],
  ['hcaptcha', 'hcaptcha.com'],
  ['turnstile', 'challenges.cloudflare.com'],
  ['captcha', 'arkoselabs.com'],
  ['captcha', 'funcaptcha.com'],
  ['captcha', 'geetest.com'],
];

/** The check vendor a request goes to, or null for any other address (also one we cannot read). */
export function checkVendorOfUrl(rawUrl: string): CheckVendor | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/u, '');
  if (RECAPTCHA_PATH_HOSTS.some((d) => under(host, d)))
    return url.pathname.toLowerCase().startsWith('/recaptcha/') ? 'recaptcha' : null;
  for (const [vendor, domain] of VENDOR_DOMAINS) if (under(host, domain)) return vendor;
  // As the page detector does for frames: any other host that calls itself a captcha. A wrong
  // match only hands one form back to the person.
  return host.includes('captcha') ? 'captcha' : null;
}
