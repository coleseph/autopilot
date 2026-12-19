/**
 * The hosts an Auto runner may talk to (T-409 part 3b). One source for every layer that enforces
 * it: the runner's in-browser request pin (`ASSET_SUFFIXES`), the runner VPC's Network Firewall
 * SNI/Host allowlist and its DNS Firewall allowlist. Tests assert the layers agree.
 *
 * `AUTO_VENDOR_DOMAINS` equals ats-core's `AUTO_SUBMIT_DOMAINS` (asserted in the runner tests).
 */
export const AUTO_VENDOR_DOMAINS: readonly string[] = ['greenhouse.io', 'lever.co', 'ashbyhq.com'];

/** Third-party asset hosts a vendor form page loads from (fonts, challenge widgets are NOT solved). */
export const AUTO_ASSET_DOMAINS: readonly string[] = ['gstatic.com', 'recaptcha.net'];

/** Every registrable domain (and its subdomains) the runner network lets through. */
export const AUTO_EGRESS_DOMAINS: readonly string[] = [
  ...AUTO_VENDOR_DOMAINS,
  ...AUTO_ASSET_DOMAINS,
];
