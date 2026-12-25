import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveDeployment } from '@autopilot/ats-core';
import {
  checkEgress,
  createGuardedFetch,
  effectiveNodeRequestUrl,
  MAX_REDIRECTS,
  EgressBlockedError,
  installEgressGuard,
  type InstalledEgressGuard,
} from './egress.js';

const DEV = resolveDeployment({ buildTarget: 'dev', env: { AUTOPILOT_ENV: 'prod' } });
const PROD = resolveDeployment({ buildTarget: 'prod', env: { AUTOPILOT_ENV: 'prod' } });
const REAL = 'https://boards.greenhouse.io/v1/boards/acme/jobs/123';

describe('checkEgress (pure)', () => {
  const policy = {
    deployment: DEV,
    extraAllowedHosts: ['*.amazonaws.com', 'api.example.test', 'boards.greenhouse.io'],
  };

  it.each([
    ['http://127.0.0.1:4100/x', true],
    ['https://s3.us-east-1.amazonaws.com/b', true],
    ['https://api.example.test/v1', true],
    [REAL, false],
    ['https://jobs.lever.co/acme/1/apply', false],
    ['https://example.com/', false],
    ['::nope', false],
  ])('%s -> allowed=%s', (url, allowed) => {
    expect(checkEgress(policy, url).allowed).toBe(allowed);
  });

  it('refuses employer hosts even when someone adds them to the allowlist', () => {
    expect(checkEgress(policy, REAL)).toEqual({
      allowed: false,
      host: 'boards.greenhouse.io',
      reason: 'real employer / job board',
    });
  });

  it('defers to infrastructure in prod', () => {
    expect(checkEgress({ deployment: PROD }, REAL).allowed).toBe(true);
  });
});

describe('installed egress guard (integration)', () => {
  let server: http.Server;
  let fixtureOrigin: string;
  let guard: InstalledEgressGuard | undefined;
  const logger = { warn: vi.fn(), info: vi.fn() };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const redirects: Record<string, string> = {
        '/out': 'https://boards.greenhouse.io/acme/jobs/1',
        '/out-relative-host': '//jobs.lever.co/acme',
        '/in': '/ok',
        '/see-other': '/echo-method',
        '/loop': '/loop',
      };
      // 3xx codes that are not redirects in the fetch spec, each with a Location to an employer host.
      const notRedirects: Record<string, number> = { '/s300': 300, '/s304': 304, '/s399': 399 };
      const final = notRedirects[req.url ?? ''];
      if (final !== undefined) {
        res.writeHead(final, { location: 'https://boards.greenhouse.io/acme/jobs/1' });
        res.end();
        return;
      }
      const target = redirects[req.url ?? ''];
      if (target !== undefined) {
        res.writeHead(req.url === '/see-other' ? 303 : 302, { location: target });
        res.end();
        return;
      }
      res.end(req.url === '/echo-method' ? (req.method ?? '') : 'fixture ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    fixtureOrigin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  });
  afterEach(() => {
    guard?.uninstall();
    guard = undefined;
    logger.warn.mockClear();
  });

  it('in this test process (CI markers present) the default install is active', () => {
    guard = installEgressGuard({ logger, extraAllowedHosts: [] });
    expect(guard.active).toBe(true);
  });

  it('blocks and logs fetch to a real Greenhouse URL before any network I/O', async () => {
    guard = installEgressGuard({ deployment: DEV, logger });
    await expect(fetch(REAL, { method: 'POST', body: 'x' })).rejects.toBeInstanceOf(
      EgressBlockedError,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'egress.blocked',
      expect.objectContaining({ host: 'boards.greenhouse.io', via: 'fetch' }),
    );
  });

  it('blocks node:https and node:http requests too', () => {
    guard = installEgressGuard({ deployment: DEV, logger });
    expect(() => https.request(REAL)).toThrow(EgressBlockedError);
    expect(() => https.get({ hostname: 'jobs.lever.co', path: '/acme' })).toThrow(
      EgressBlockedError,
    );
    expect(() => http.request({ host: 'example.com', path: '/' })).toThrow(EgressBlockedError);
    expect(logger.warn).toHaveBeenCalledTimes(3);
  });

  it('still reaches loopback fixtures through fetch and node:http', async () => {
    guard = installEgressGuard({ deployment: DEV, logger });
    expect(await (await fetch(fixtureOrigin)).text()).toBe('fixture ok');
    const body = await new Promise<string>((resolve, reject) => {
      http
        .get(`${fixtureOrigin}/x`, (res) => {
          let data = '';
          res.on('data', (c: Buffer) => (data += c.toString()));
          res.on('end', () => {
            resolve(data);
          });
        })
        .on('error', reject);
    });
    expect(body).toBe('fixture ok');
  });

  it('is a no-op in prod and restores originals on uninstall', () => {
    const original = globalThis.fetch;
    const prodGuard = installEgressGuard({ deployment: PROD, logger });
    expect(prodGuard.active).toBe(false);
    expect(globalThis.fetch).toBe(original);
    guard = installEgressGuard({ deployment: DEV, logger });
    expect(globalThis.fetch).not.toBe(original);
    guard.uninstall();
    guard = undefined;
    expect(globalThis.fetch).toBe(original);
  });

  it('refuses node:http when the options object overrides the URL host', () => {
    guard = installEgressGuard({ deployment: DEV, logger });
    expect(() => http.request(`${fixtureOrigin}/`, { hostname: 'boards.greenhouse.io' })).toThrow(
      EgressBlockedError,
    );
    expect(() => https.request(new URL(fixtureOrigin), { host: 'jobs.lever.co' })).toThrow(
      EgressBlockedError,
    );
    expect(() =>
      http.get(`${fixtureOrigin}/`, { protocol: 'http:', hostname: 'example.com' }),
    ).toThrow(EgressBlockedError);
  });

  it('refuses node:http requests that bring their own DNS lookup or socket factory', () => {
    guard = installEgressGuard({ deployment: DEV, logger });
    const lookup = vi.fn();
    expect(() => http.request({ hostname: '127.0.0.1', lookup })).toThrow(EgressBlockedError);
    expect(() => http.request(`${fixtureOrigin}/`, { createConnection: vi.fn() })).toThrow(
      EgressBlockedError,
    );
    expect(lookup).not.toHaveBeenCalled();
  });

  it('refuses a fixture redirect to an employer host before following it', async () => {
    const inner = vi.fn<typeof fetch>((input, init) => fetch(input, init));
    const guarded = createGuardedFetch({ deployment: DEV }, inner, logger);
    await expect(guarded(`${fixtureOrigin}/out`)).rejects.toBeInstanceOf(EgressBlockedError);
    await expect(guarded(`${fixtureOrigin}/out-relative-host`)).rejects.toBeInstanceOf(
      EgressBlockedError,
    );
    expect(inner).toHaveBeenCalledTimes(2);
    for (const [url, init] of inner.mock.calls) {
      expect(url instanceof Request ? url.url : url.toString()).toContain('127.0.0.1');
      expect(init?.redirect).toBe('manual');
    }
    expect(logger.warn).toHaveBeenCalledWith(
      'egress.blocked',
      expect.objectContaining({ host: 'boards.greenhouse.io', via: 'fetch:redirect' }),
    );
  });

  it('blocks the redirect bypass through the installed global fetch too', async () => {
    guard = installEgressGuard({ deployment: DEV, logger });
    await expect(fetch(`${fixtureOrigin}/out`)).rejects.toBeInstanceOf(EgressBlockedError);
  });

  it('still follows allowed redirects, rewriting POST to GET on 303', async () => {
    guard = installEgressGuard({ deployment: DEV, logger });
    expect(await (await fetch(`${fixtureOrigin}/in`)).text()).toBe('fixture ok');
    expect(
      await (await fetch(`${fixtureOrigin}/see-other`, { method: 'POST', body: 'x' })).text(),
    ).toBe('GET');
  });

  it('follows only the fetch spec redirect codes; any other 3xx with a Location is the final response', async () => {
    const inner = vi.fn<typeof fetch>((input, init) => fetch(input, init));
    const guarded = createGuardedFetch({ deployment: DEV }, inner, logger);
    for (const status of [300, 304, 399]) {
      inner.mockClear();
      const res = await guarded(`${fixtureOrigin}/s${String(status)}`);
      expect(res.status).toBe(status);
      await res.body?.cancel();
      expect(inner).toHaveBeenCalledTimes(1);
    }
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('hands 3xx back untouched in manual mode and caps redirect loops', async () => {
    guard = installEgressGuard({ deployment: DEV, logger });
    const manual = await fetch(`${fixtureOrigin}/out`, { redirect: 'manual' });
    expect(manual.status).toBe(302);
    await manual.body?.cancel();
    await expect(fetch(`${fixtureOrigin}/loop`)).rejects.toThrow(`> ${String(MAX_REDIRECTS)}`);
  });
});

describe('effectiveNodeRequestUrl', () => {
  it.each([
    [['http://127.0.0.1:1/x'], 'http://127.0.0.1/'],
    [['http://127.0.0.1/', { hostname: 'boards.greenhouse.io' }], 'http://boards.greenhouse.io/'],
    [[new URL('https://127.0.0.1/'), { host: 'jobs.lever.co' }], 'https://jobs.lever.co/'],
    [[{ hostname: '::1' }], 'http://[::1]/'],
    [[{}], 'http://localhost/'],
    [[{ host: 'example.com', protocol: 'https:' }], 'https://example.com/'],
  ] as const)('%j -> %s', (args, expected) => {
    expect(effectiveNodeRequestUrl(args, 'http:')).toBe(expected);
  });
});
