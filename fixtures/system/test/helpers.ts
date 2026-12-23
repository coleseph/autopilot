import { request } from 'node:http';
import { boardConnectors, createDiscoveryRuntime, discoveryClient } from '@autopilot/sources';
import type { BoardRef, Resolver, Transport } from '@autopilot/sources';

export const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';

/** Every host resolves to a public documentation address: the transport below never uses it. */
const resolve: Resolver = () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]);

/** A discovery Transport that sends each https request to the fixture server, as the host's path. */
export function fixtureTransport(origin: string): Transport {
  const target = new URL(origin);
  return (req) =>
    new Promise((resolveResponse, reject) => {
      const r = request(
        {
          host: target.hostname,
          port: target.port,
          method: 'GET',
          path: `/${req.url.hostname}${req.url.pathname}${req.url.search}`,
          headers: req.headers,
          signal: req.signal,
          agent: false,
        },
        (res) => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers))
            if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
          resolveResponse({ status: res.statusCode ?? 0, headers, body: res });
        },
      );
      r.on('error', reject);
      r.end();
    });
}

export function discovery(origin: string) {
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport: fixtureTransport(origin),
    resolve,
    hostPolicy: { maxConcurrent: 2, minIntervalMs: 0 },
  });
  return { rt, client: discoveryClient(rt.fetcher, 'api', rt.robots) };
}

export const board = (ats: string, slug: string, etag: string | null = null): BoardRef => ({
  id: '00000000-0000-4000-8000-000000000001',
  ats,
  slug,
  url: null,
  etag,
});

export const connectors = boardConnectors();
