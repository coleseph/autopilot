/** SSRF negative tests (T-301 AC 1, S1; TM-DSC-01, AB-04). */
import { describe, expect, it } from 'vitest';
import { createSafeFetcher } from '../fetcher.js';
import {
  assertFetchableUrl,
  FetchPolicyError,
  isPublicAddress,
  resolvePublic,
} from '../net-policy.js';
import { fakeTransport, tableResolver, UA } from './fakes.js';

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
    return undefined;
  } catch (err) {
    return err instanceof FetchPolicyError ? err.code : 'other';
  }
};
const asyncCode = (p: Promise<unknown>): Promise<string | undefined> =>
  p.then(
    () => undefined,
    (err: unknown) => (err instanceof FetchPolicyError ? err.code : 'other'),
  );

describe('URL policy', () => {
  it.each([
    ['http://boards.example.com/x', 'scheme_not_allowed'],
    ['ftp://boards.example.com/x', 'scheme_not_allowed'],
    ['file:///etc/passwd', 'scheme_not_allowed'],
    ['gopher://boards.example.com/', 'scheme_not_allowed'],
    ['https://boards.example.com:8443/x', 'port_not_allowed'],
    ['https://boards.example.com:80/x', 'port_not_allowed'],
    ['https://boards.example.com:22/x', 'port_not_allowed'],
    ['https://user:pw@boards.example.com/x', 'credentials_in_url'],
    ['https://127.0.0.1/', 'ip_literal_host'],
    ['https://169.254.169.254/latest/meta-data/', 'ip_literal_host'],
    ['https://2130706433/', 'ip_literal_host'], // decimal 127.0.0.1
    ['https://0x7f.1/', 'ip_literal_host'], // hex shorthand
    ['https://[::1]/', 'ip_literal_host'],
    ['https://[fd00:ec2::254]/', 'ip_literal_host'],
    ['https://localhost/', 'host_not_allowed'],
    ['https://metadata/', 'host_not_allowed'],
    ['https://db.internal/', 'host_not_allowed'],
    ['https://printer.local/', 'host_not_allowed'],
    ['https://router.home.arpa/', 'host_not_allowed'],
    ['not a url', 'host_not_allowed'],
  ])('refuses %s', (url, expected) => {
    expect(code(() => assertFetchableUrl(url))).toBe(expected);
  });

  it.each(['https://boards-api.greenhouse.io/v1/boards/acme/jobs', 'https://jobs.lever.co:443/x'])(
    'accepts %s',
    (url) => {
      expect(code(() => assertFetchableUrl(url))).toBeUndefined();
    },
  );
});

describe('address policy (after DNS)', () => {
  it.each([
    '0.0.0.0',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1', // CGNAT
    '100.127.255.254',
    '127.0.0.1',
    '127.53.0.1',
    '169.254.169.254', // AWS / GCP / Azure metadata
    '169.254.170.2', // ECS task metadata
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.192',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:7f00:1',
    '::127.0.0.1',
    '64:ff9b::a9fe:a9fe', // NAT64 of 169.254.169.254
    '2001:db8::1',
    '2002:7f00:1::1', // 6to4 of 127.0.0.1
    'fc00::1',
    'fd00:ec2::254', // AWS IMDS over IPv6
    'fe80::1',
    'ff02::1',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['93.184.216.34', '104.18.0.1', '2606:4700::1111', '2a00:1450:4001::200e'])(
    'allows %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it('refuses a host when any one answer is private (mixed DNS)', async () => {
    const resolve = tableResolver({ 'evil.example.com': ['93.184.216.34', '10.0.0.5'] });
    expect(await asyncCode(resolvePublic('evil.example.com', resolve))).toBe('address_not_public');
  });

  it('refuses a host with no answers', async () => {
    const resolve = tableResolver({ 'empty.example.com': [] });
    expect(await asyncCode(resolvePublic('empty.example.com', resolve))).toBe('dns_no_answer');
  });
});

describe('fetcher enforces the policy on every hop', () => {
  const resolve = tableResolver({
    'rebind.example.com': ['169.254.169.254'],
    'inside.example.com': ['10.1.2.3'],
  });

  it('never opens a connection to a host resolving to a private address', async () => {
    const transport = fakeTransport(() => ({ status: 200, body: 'secret' }));
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA });
    expect(await asyncCode(fetch({ url: 'https://rebind.example.com/latest/meta-data/' }))).toBe(
      'address_not_public',
    );
    expect(transport.requests).toHaveLength(0);
  });

  it('connects to exactly the address it checked (pinned)', async () => {
    const transport = fakeTransport(() => ({ status: 200, body: '{}' }));
    const fetch = createSafeFetcher({
      transport,
      resolve: tableResolver({ 'boards.example.com': ['93.184.216.34'] }),
      userAgent: UA,
    });
    await fetch({ url: 'https://boards.example.com/x' });
    expect(transport.requests[0]?.address).toEqual({ address: '93.184.216.34', family: 4 });
  });

  it.each([
    ['http://boards.example.com/x', 'scheme_not_allowed'],
    ['https://inside.example.com/x', 'address_not_public'],
    ['https://boards.example.com:8443/x', 'port_not_allowed'],
    ['https://169.254.169.254/', 'ip_literal_host'],
    ['https://localhost/', 'host_not_allowed'],
  ])('re-validates a redirect to %s', async (location, expected) => {
    const transport = fakeTransport((req) =>
      req.url.hostname === 'start.example.com'
        ? { status: 302, headers: { location } }
        : { status: 200, body: 'reached' },
    );
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA });
    expect(await asyncCode(fetch({ url: 'https://start.example.com/' }))).toBe(expected);
    expect(transport.requests.map((r) => r.url.hostname)).toEqual(['start.example.com']);
  });

  it('follows at most 3 redirects', async () => {
    const transport = fakeTransport((req) => {
      const n = Number(req.url.pathname.slice(1));
      return { status: 301, headers: { location: `/${String(n + 1)}` } };
    });
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA });
    expect(await asyncCode(fetch({ url: 'https://loop.example.com/0' }))).toBe(
      'too_many_redirects',
    );
    expect(transport.requests).toHaveLength(4);
  });

  it('follows up to 3 public redirects and reports them', async () => {
    const transport = fakeTransport((req) => {
      const n = Number(req.url.pathname.slice(1));
      return n < 3
        ? {
            status: 307,
            headers: { location: `https://hop${String(n + 1)}.example.com/${String(n + 1)}` },
          }
        : { status: 200, body: 'ok' };
    });
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA });
    const res = await fetch({ url: 'https://hop0.example.com/0' });
    expect(res.body.toString()).toBe('ok');
    expect(res.redirects).toHaveLength(3);
    expect(res.url).toBe('https://hop3.example.com/3');
  });

  it('requires an honest User-Agent with a contact page', () => {
    const transport = fakeTransport(() => ({ status: 200 }));
    expect(() => createSafeFetcher({ transport, userAgent: 'Mozilla/5.0' })).toThrow(/userAgent/);
  });
});

describe('allowHost', () => {
  const resolve = tableResolver();
  const onlyAcme = (host: string): boolean =>
    host === 'acme.example' || host === 'www.acme.example';

  it('refuses a requested host that is not allowed, before any connection', async () => {
    const transport = fakeTransport(() => ({ status: 200, body: 'x' }));
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA, allowHost: onlyAcme });
    expect(await asyncCode(fetch({ url: 'https://other.example/' }))).toBe('host_not_allowed');
    expect(transport.requests).toEqual([]);
  });

  it('refuses a redirect hop that leaves the allowed hosts, and connects to nothing there', async () => {
    const transport = fakeTransport((req) =>
      req.url.hostname === 'acme.example'
        ? { status: 302, headers: { location: 'https://elsewhere.example/profile' } }
        : { status: 200, body: 'reached' },
    );
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA, allowHost: onlyAcme });
    expect(await asyncCode(fetch({ url: 'https://acme.example/team' }))).toBe('host_not_allowed');
    expect(transport.requests.map((r) => r.url.hostname)).toEqual(['acme.example']);
  });

  it('allows a redirect between allowed hosts', async () => {
    const transport = fakeTransport((req) =>
      req.url.hostname === 'acme.example'
        ? { status: 301, headers: { location: 'https://www.acme.example/team' } }
        : { status: 200, body: 'ok' },
    );
    const fetch = createSafeFetcher({ transport, resolve, userAgent: UA, allowHost: onlyAcme });
    const res = await fetch({ url: 'https://acme.example/team' });
    expect(res.status).toBe(200);
    expect(res.redirects).toEqual(['https://www.acme.example/team']);
  });
});
