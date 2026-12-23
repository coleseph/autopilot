/**
 * T-728 D6: discovery on the fixture network (dev/test system test only). The crawler keeps its
 * whole pipeline (robots, politeness, the shared budget, limits, no redirects); only the socket
 * changes. A board host on the fixture list is fetched from `<origin>/<host><path>` over loopback
 * http, and every other host is refused before any connection. Name resolution answers a fixed
 * placeholder that is never dialled, so no DNS query leaves the machine either.
 */
import { request } from 'node:http';
import { FIXTURE_NETWORK_HOSTS } from '@autopilot/config';
import { FetchPolicyError, type Resolver, type Transport } from '@autopilot/sources';

/**
 * Never connected to: the transport below dials the fixture origin and ignores the pinned address.
 * It must pass the fetcher's public-address check, so it is a public address; were it ever dialled,
 * the process egress guard would refuse and count it.
 */
const PLACEHOLDER = { address: '1.1.1.1', family: 4 } as const;

export const fixtureResolver: Resolver = (hostname) =>
  FIXTURE_NETWORK_HOSTS.has(hostname.toLowerCase())
    ? Promise.resolve([PLACEHOLDER])
    : Promise.reject(new FetchPolicyError('dns_no_answer', 'host is not on the fixture network'));

export function fixtureTransport(origin: string): Transport {
  const fixture = new URL(origin);
  return (req) =>
    new Promise((resolve, reject) => {
      const host = req.url.hostname.toLowerCase();
      if (req.url.protocol !== 'https:' || !FIXTURE_NETWORK_HOSTS.has(host)) {
        reject(new FetchPolicyError('host_not_allowed', 'host is not on the fixture network'));
        return;
      }
      const target = new URL(`/${host}${req.url.pathname}${req.url.search}`, fixture.origin);
      const r = request(
        target,
        { method: 'GET', headers: req.headers, signal: req.signal, agent: false },
        (res) => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers))
            if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
          resolve({ status: res.statusCode ?? 0, headers, body: res });
        },
      );
      r.on('error', reject);
      r.end();
    });
}
