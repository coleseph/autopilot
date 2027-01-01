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

/**
 * CO-17 (TM-RUN-02): the per-attempt egress pin. Each attempt runs in its vendor's own runner
 * subnets, and the Network Firewall lets those subnets reach only that vendor's exact hosts (plus
 * the shared asset domains). SNI names a host, not a tenant, so this is the finest pin TLS allows;
 * another tenant's board on the same host stays covered by the browser host pin and SubmitGate.
 *
 * Add a vendor at the END only: the runner network hands out address blocks in this order, and a
 * vendor put in the middle moves the subnets of those after it (T-759; infra layout test).
 */
export const AUTO_VENDORS = ['greenhouse', 'lever', 'ashby'] as const;
export type AutoVendor = (typeof AUTO_VENDORS)[number];

export interface VendorEgress {
  /** Hosts an attempt may target (the application page). The launcher refuses any other host. */
  readonly targets: readonly string[];
  /** Every exact host the vendor's subnets may reach: the targets plus the vendor's API hosts. */
  readonly hosts: readonly string[];
}

export const AUTO_VENDOR_EGRESS: Readonly<Record<AutoVendor, VendorEgress>> = {
  greenhouse: {
    targets: [
      'boards.greenhouse.io',
      'job-boards.greenhouse.io',
      'boards.eu.greenhouse.io',
      'job-boards.eu.greenhouse.io',
    ],
    hosts: [
      'boards.greenhouse.io',
      'job-boards.greenhouse.io',
      'boards.eu.greenhouse.io',
      'job-boards.eu.greenhouse.io',
      'boards-api.greenhouse.io',
      'boards-api.eu.greenhouse.io',
      'assets.greenhouse.io',
    ],
  },
  lever: {
    targets: ['jobs.lever.co', 'jobs.eu.lever.co'],
    hosts: ['jobs.lever.co', 'jobs.eu.lever.co', 'api.lever.co', 'api.eu.lever.co'],
  },
  ashby: {
    targets: ['jobs.ashbyhq.com'],
    hosts: ['jobs.ashbyhq.com', 'api.ashbyhq.com'],
  },
};

/**
 * The most attempts of one vendor running at once. Every task takes one address in its vendor's
 * subnet of one AZ, so each such subnet must hold this many (infra test); past it RunTask fails
 * and the attempt fails closed (no task, the hand-off file deleted).
 *
 * NOT ENFORCED YET: only infra tests read this number. Nothing in the launcher or the API counts
 * running attempts, so until T-759 AC 3 is built the real stop is the subnet size (about 251 per
 * zone). AC 3 must be built before the first run against a real hiring system, pilot included.
 */
export const AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR = 25;

const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u;

/** Lowercase, without a trailing dot; `undefined` for anything that is not a plain host name. */
export function normalizeHost(raw: string): string | undefined {
  const host = raw.trim().toLowerCase().replace(/\.$/u, '');
  if (host.length === 0 || host.length > 253) return undefined;
  const labels = host.split('.');
  if (labels.length < 2) return undefined;
  return labels.every((l) => l.length <= 63 && LABEL.test(l)) ? host : undefined;
}

/** The vendor whose exact target list holds this host, or `undefined` (never a suffix match). */
export function vendorForTarget(raw: string): AutoVendor | undefined {
  const host = normalizeHost(raw);
  if (host === undefined) return undefined;
  return AUTO_VENDORS.find((v) => AUTO_VENDOR_EGRESS[v].targets.includes(host));
}
