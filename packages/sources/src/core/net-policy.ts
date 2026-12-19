/**
 * Where the discovery fetcher may connect (T-301 S1, TM-DSC-01, AB-04).
 *
 * Only https on port 443, only DNS names (no IP literals, no userinfo, no
 * single-label or internal names), and every resolved address must be public
 * unicast. The check runs on the URL and again on every DNS answer, and the
 * transport then connects to the checked address, so DNS rebinding cannot swap
 * in a private address between check and connect.
 */
import { BlockList, isIP } from 'node:net';

export class FetchPolicyError extends Error {
  constructor(
    readonly code:
      | 'scheme_not_allowed'
      | 'port_not_allowed'
      | 'credentials_in_url'
      | 'ip_literal_host'
      | 'host_not_allowed'
      | 'address_not_public'
      | 'dns_no_answer'
      | 'too_many_redirects'
      | 'redirect_without_location'
      | 'response_too_large'
      | 'timeout'
      | 'unsupported_encoding'
      | 'robots_disallowed',
    message: string,
  ) {
    super(message);
    this.name = 'FetchPolicyError';
  }
}

const BLOCKED_V4: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, incl. cloud metadata 169.254.169.254
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments (incl. 192.0.0.192 Oracle metadata)
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, incl. broadcast
];

const BLOCKED_V6: readonly (readonly [string, number])[] = [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['::ffff:0:0', 96], // IPv4-mapped (checked again as IPv4 below)
  ['64:ff9b::', 96], // NAT64 well-known prefix
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments (incl. Teredo)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['fc00::', 7], // unique local, incl. AWS IMDS fd00:ec2::254
  ['fe80::', 10], // link-local
  ['fec0::', 10], // deprecated site-local
  ['ff00::', 8], // multicast
];

// Separate lists: Node matches IPv4 addresses against IPv4-mapped IPv6 rules too.
const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
for (const [net, prefix] of BLOCKED_V4) blockedV4.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of BLOCKED_V6) blockedV6.addSubnet(net, prefix, 'ipv6');

/** IPv4 address embedded in an IPv4-mapped or IPv4-compatible IPv6 address, if any. */
function embeddedV4(address: string): string | undefined {
  const m = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return m?.[1];
}

/** True when `address` is a public unicast IP we may connect to. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  if (family === 6) {
    const v4 = embeddedV4(address);
    if (v4 !== undefined) return false;
    // Global unicast is 2000::/3 only; everything else is special-purpose.
    const first = Number.parseInt(address.split(':')[0] ?? '', 16);
    if (Number.isNaN(first) || first < 0x2000 || first > 0x3fff) return false;
    return !blockedV6.check(address, 'ipv6');
  }
  return false;
}

const INTERNAL_SUFFIXES = [
  '.local',
  '.localhost',
  '.internal',
  '.intranet',
  '.lan',
  '.home.arpa',
  '.corp',
  '.private',
];

/**
 * Validates a URL before any DNS lookup. Returns the parsed URL.
 * Throws FetchPolicyError with a stable code on refusal.
 */
export function assertFetchableUrl(input: string | URL): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new FetchPolicyError('host_not_allowed', 'not a valid absolute URL');
  }
  if (url.protocol !== 'https:') {
    throw new FetchPolicyError('scheme_not_allowed', `scheme ${url.protocol} is not allowed`);
  }
  if (url.port !== '' && url.port !== '443') {
    throw new FetchPolicyError('port_not_allowed', `port ${url.port} is not allowed`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new FetchPolicyError('credentials_in_url', 'URLs with credentials are not allowed');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') || isIP(host) !== 0) {
    throw new FetchPolicyError('ip_literal_host', 'IP literal hosts are not allowed');
  }
  if (
    !host.includes('.') ||
    host === 'localhost' ||
    INTERNAL_SUFFIXES.some((s) => host.endsWith(s)) ||
    !/^[a-z0-9.-]+$/.test(host)
  ) {
    throw new FetchPolicyError('host_not_allowed', `host ${host} is not allowed`);
  }
  return url;
}

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type Resolver = (hostname: string) => Promise<readonly ResolvedAddress[]>;

/**
 * Resolves `hostname` and checks every answer. Any non-public answer refuses the
 * whole host (an attacker controlling DNS could otherwise mix one public and one
 * private record). Returns the address to connect to.
 */
export async function resolvePublic(hostname: string, resolve: Resolver): Promise<ResolvedAddress> {
  const answers = await resolve(hostname);
  if (answers.length === 0)
    throw new FetchPolicyError('dns_no_answer', `no address for ${hostname}`);
  for (const a of answers) {
    if (!isPublicAddress(a.address)) {
      throw new FetchPolicyError(
        'address_not_public',
        `${hostname} resolves to a non-public address`,
      );
    }
  }
  // Non-empty, checked above.
  return answers[0] as ResolvedAddress;
}
