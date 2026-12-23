/**
 * T-728 D2: the system test's fixture network. With FIXTURE_NETWORK_ORIGIN set (dev/test only,
 * literal loopback), a request to one of a fixed list of vendor origins is rewritten to
 * `<origin>/<host><path>` on the fixture server; any other request that is not to loopback is
 * refused. The list is code, so the setting cannot turn the wrapper into a general proxy.
 *
 * This only routes. The count the harness asserts comes from the process-level egress guard
 * (tools/system-test/egress-guard.mjs), which also sees clients that do not use this fetch.
 */
import { isLocalEnv, type Deploy } from './boot.js';

/** Exact origins the fixture server stands in for. Hosts match exactly, never by suffix. */
export const FIXTURE_NETWORK_HOSTS: ReadonlySet<string> = new Set([
  'boards-api.greenhouse.io',
  'api.lever.co',
  'api.ashbyhq.com',
  'gmail.googleapis.com',
  'oauth2.googleapis.com',
  'www.googleapis.com',
]);

/** Fake endpoints that read the bearer token (the fake Gmail API checks it was the one issued). */
const KEEP_AUTHORIZATION: ReadonlySet<string> = new Set(['gmail.googleapis.com']);

export class EgressRefusedError extends Error {
  constructor(readonly host: string) {
    super('outbound request refused by the fixture network');
    this.name = 'EgressRefusedError';
  }
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const LOOPBACK = new Set(['127.0.0.1', '[::1]']);

/** Wraps `base` so every request goes to the fixture server or to loopback, or is refused. */
export function fixtureNetworkFetch(origin: string, base: FetchLike): FetchLike {
  const fixture = new URL(origin);
  if (fixture.protocol !== 'http:' || !LOOPBACK.has(fixture.hostname) || fixture.pathname !== '/')
    throw new Error('fixture network origin must be a literal loopback http origin');
  return (url, init) => {
    const target = new URL(url);
    if (LOOPBACK.has(target.hostname)) return base(url, init);
    const host = target.hostname.toLowerCase();
    if (target.protocol !== 'https:' || target.port !== '' || !FIXTURE_NETWORK_HOSTS.has(host))
      return Promise.reject(new EgressRefusedError(host));
    const rewritten = new URL(`/${host}${target.pathname}${target.search}`, fixture.origin);
    const headers = new Headers(init?.headers);
    if (!KEEP_AUTHORIZATION.has(host)) headers.delete('authorization');
    return base(rewritten.href, { ...init, headers, redirect: 'manual' });
  };
}

/**
 * The composition roots' fetch: `base` unchanged without an origin; with one, the fixture network.
 * Throws outside dev and test, a second line behind the config refusal.
 */
export function withFixtureNetwork(
  deploy: Deploy,
  origin: string | undefined,
  base: FetchLike,
): FetchLike {
  if (origin === undefined) return base;
  if (!isLocalEnv(deploy)) throw new Error('the fixture network is for dev and test only');
  return fixtureNetworkFetch(origin, base);
}
