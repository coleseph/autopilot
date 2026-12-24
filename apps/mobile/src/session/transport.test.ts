/**
 * T-910 part 2, test 2 and the T-904 transport contract: the real bearer transport and token
 * keeper against the fake auth API. The contract cases are the same ones the cookie transport on
 * web passes, so the two cannot drift apart.
 */
import { createGrantStore } from '@autopilot/app-client';
import {
  transportContractCases,
  type ContractHarness,
  type HarnessConfig,
} from '@autopilot/app-client/testing';
import { callRoute, filesGet } from '@autopilot/contracts';
import { FILE_ID } from '@autopilot/app-client/testing';
import { fromBase64url } from './encoding';
import { createFakeAuthApi } from './testing/fake-api';
import { memoryVault, scriptedBrowser, testPorts } from './testing/ports';
import { CONFIG, signedIn } from './testing/setup';
import { createTokenKeeper, LOST_RESPONSE_RETRIES_MS } from './tokens';
import { createBearerTransport } from './transport';

const MARKER = 'grant-value-for-one-call';

function harness(config: HarnessConfig): ContractHarness {
  const origin = config.origin ?? '';
  const api = createFakeAuthApi(origin, { checkProofs: false });
  const pair = api.seed();
  const ports = testPorts({
    fetch: api.fetch,
    browser: scriptedBrowser(() => ({ type: 'cancel' })),
    vault: memoryVault({ refreshToken: pair.refreshToken, pairingId: 'p', installationId: 'i' }),
  });
  const conf = { ...CONFIG, apiOrigin: origin };
  const keeper = createTokenKeeper(ports, conf);
  keeper.accept(pair);
  const transport = createBearerTransport({
    ports,
    config: conf,
    keeper,
    signedIn: () => config.signedIn,
    onRefused: () => Promise.resolve(),
    ...(config.traceId ? { traceId: config.traceId } : {}),
  });
  let down = false;
  const fetchOf = api.fetch;
  Object.assign(ports, {
    // The contract is about the transport, so proofs go unchecked here; the session tests and
    // test 4 check them. The key is made synchronously because a harness is built synchronously.
    deviceKey: { ...ports.deviceKey, sign: () => Promise.resolve(new Uint8Array(64)) },
    fetch: ((url: string, init?: RequestInit) =>
      down
        ? Promise.reject(new TypeError('Network request failed'))
        : fetchOf(url, init)) as typeof fetch,
  });
  return {
    transport,
    get requests() {
      return api.sent.map((s) => ({ url: s.url, method: s.method, headers: s.headers }));
    },
    get secrets() {
      return [...api.issued.access, ...api.issued.refresh];
    },
    grantMarker: MARKER,
    grant: () => transport.issueGrant(MARKER),
    foreignGrant: () => createGrantStore<string>().issue('other'),
    respond: (status, body) => {
      api.answerCalls(status, body);
    },
    failNetwork: () => {
      down = true;
    },
    refreshCount: () => api.refreshCount(),
    expireToken: () => {
      api.expireAccess();
    },
  };
}

describe('T-904 transport contract: the phone bearer transport', () => {
  for (const c of transportContractCases().filter((k) => k.kinds.includes('bearer')))
    it(c.name, async () => {
      expect(await c.check(harness)).toEqual([]);
    });
});

describe('T-910 test 2: one refresh at a time', () => {
  it('100 concurrent calls with an expired access token make exactly one refresh (acceptance 1)', async () => {
    const r = await signedIn();
    r.api.expireAccess();
    const opts = await r.session.transport.options();
    const all = await Promise.all(
      Array.from({ length: 100 }, () => callRoute(filesGet, { params: { id: FILE_ID } }, opts)),
    );
    expect(all).toHaveLength(100);
    expect(r.api.refreshCount()).toBe(1);
  });

  it('refreshes early, 60 s before the access token expires, on the next call', async () => {
    const r = await signedIn();
    r.ports.clock.advance(14 * 60_000 + 1);
    await callRoute(filesGet, { params: { id: FILE_ID } }, await r.session.transport.options());
    expect(r.api.refreshCount()).toBe(1);
  });

  it('a lost response is retried with the same token at 0, 1 and 3 s, inside the grace', async () => {
    const r = await signedIn();
    const old = r.ports.vault.peek()?.refreshToken ?? '';
    r.api.refreshes('lose', 'down');
    r.api.expireAccess();
    const opts = await r.session.transport.options();
    await callRoute(filesGet, { params: { id: FILE_ID } }, opts);
    const sentTokens = r.api.sent
      .filter((s) => s.url.endsWith('/refresh'))
      .map((s) => (JSON.parse(s.body) as { refreshToken: string }).refreshToken);
    expect(sentTokens).toEqual([old, old, old]);
    expect(r.ports.clock.sleeps).toEqual(LOST_RESPONSE_RETRIES_MS.filter((ms) => ms > 0));
    expect(r.session.view().state).toBe('signed_in');
    // Each proof is fresh: a new jti per attempt.
    const jtis = r.api.sent
      .filter((s) => s.url.endsWith('/refresh'))
      .map((s) => {
        const body = fromBase64url((s.headers.dpop ?? '').split('.')[1] ?? '');
        const claims = JSON.parse(new TextDecoder().decode(body ?? new Uint8Array())) as {
          jti: string;
        };
        return claims.jti;
      });
    expect(new Set(jtis).size).toBe(3);
  });

  it('a transient refusal backs off and keeps the session; it never signs out', async () => {
    const r = await signedIn();
    r.api.refreshes(503, 429);
    r.api.expireAccess();
    const opts = await r.session.transport.options();
    await expect(callRoute(filesGet, { params: { id: FILE_ID } }, opts)).rejects.toThrow();
    // Inside the backoff nothing is sent.
    const before = r.api.sent.length;
    await expect(callRoute(filesGet, { params: { id: FILE_ID } }, opts)).rejects.toThrow();
    expect(r.api.sent.length).toBe(before + 1);
    r.ports.clock.advance(1300);
    await expect(callRoute(filesGet, { params: { id: FILE_ID } }, opts)).rejects.toThrow();
    r.ports.clock.advance(2500);
    await callRoute(filesGet, { params: { id: FILE_ID } }, opts);
    expect(r.session.view().state).toBe('signed_in');
    expect(r.ports.vault.peek()).not.toBeNull();
  });

  it('a definite refusal on a call wipes and signs out with the revoked notice', async () => {
    const r = await signedIn();
    r.api.revoke();
    const opts = await r.session.transport.options();
    await expect(callRoute(filesGet, { params: { id: FILE_ID } }, opts)).rejects.toMatchObject({
      status: 401,
    });
    expect(r.session.view()).toEqual({ state: 'signed_out', notice: 'revoked' });
    expect(r.ports.vault.peek()).toBeNull();
  });

  it('sign-out during a refresh leaves no token behind', async () => {
    const r = await signedIn();
    r.api.expireAccess();
    const opts = await r.session.transport.options();
    const call = callRoute(filesGet, { params: { id: FILE_ID } }, opts).catch(() => null);
    await r.session.signOut();
    await call;
    expect(r.ports.vault.peek()).toBeNull();
    expect(r.session.view()).toEqual({ state: 'signed_out', notice: 'signed_out' });
  });

  it('a step-up grant goes out as X-AP-Step-Up on that one call only', async () => {
    const r = await signedIn();
    const g = r.session.transport.issueGrant('mstep-grant');
    await callRoute(filesGet, { params: { id: FILE_ID } }, await r.session.transport.options(g));
    await callRoute(filesGet, { params: { id: FILE_ID } }, await r.session.transport.options());
    const calls = r.api.sent.filter((s) => s.url.includes('/v1/files/'));
    expect(calls.map((s) => s.headers['x-ap-step-up'])).toEqual(['mstep-grant', undefined]);
  });
});
