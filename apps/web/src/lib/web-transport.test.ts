// T-904 D4: web runs the shared transport contract against its real cookie transport.
import {
  runContract,
  createNetwork,
  type ContractHarness,
  type HarnessConfig,
} from '@autopilot/app-client/testing';
import { describe, expect, it } from 'vitest';
import { webTransport } from './web-transport.js';

const COOKIES = '__Host-ap_session=s3cret; __Host-ap_csrf=c5rf; analytics=ignored';
const STEP_UP = '__Host-ap_stepup=stepup-marker';

function harness(config: HarnessConfig): ContractHarness {
  const net = createNetwork();
  const deps = {
    apiOrigin: config.origin,
    cookieHeader: config.signedIn ? COOKIES : 'analytics=ignored',
    fetch: net.fetch,
  };
  const transport = webTransport(deps, config.traceId ? { traceId: config.traceId } : {});
  return {
    transport,
    requests: net.requests,
    secrets: ['s3cret', 'c5rf'],
    grantMarker: 'stepup-marker',
    grant: () => transport.grant(STEP_UP),
    foreignGrant: () => webTransport(deps).grant(STEP_UP),
    respond: (status, body) => {
      net.script(() => ({ status, body }));
    },
    failNetwork: () => {
      net.script(() => 'network_error');
    },
    refreshCount: () => 0,
    expireToken: () => undefined,
  };
}

describe('the cookie transport', () => {
  it('passes every cookie case of the shared transport contract', async () => {
    expect(await runContract(harness, 'cookie')).toEqual([]);
  });

  it('forwards only the app’s own cookies and the CSRF token, never anything else', async () => {
    const h = harness({ signedIn: true, origin: 'https://api.test' });
    const opts = await h.transport.options();
    const auth = await opts.getAuth?.();
    expect(auth?.cookie).toBe('__Host-ap_session=s3cret; __Host-ap_csrf=c5rf');
    expect(auth?.['x-csrf-token']).toBe('c5rf');
    expect(opts.validateResponses).toBeUndefined();
  });

  it('passes the T-802 request signer through to the call', async () => {
    const sign = (method: string, path: string): Record<string, string> => ({
      'x-test-sig': `${method} ${path}`,
    });
    const t = webTransport({ apiOrigin: 'https://api.test', cookieHeader: COOKIES, sign });
    const opts = await t.options();
    expect(opts.signRequest?.('GET', '/v1/x')).toEqual({ 'x-test-sig': 'GET /v1/x' });
  });
});
