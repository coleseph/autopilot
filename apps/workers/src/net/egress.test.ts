import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveDeployment } from '@autopilot/ats-core';
import {
  checkEgress,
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
    server = http.createServer((_req, res) => res.end('fixture ok'));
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
});
