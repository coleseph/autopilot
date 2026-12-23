import { describe, expect, it, vi } from 'vitest';
import { challengeFor } from './pkce.js';
import {
  PAIR_STATE_KEY,
  readRedirect,
  redirectUriFor,
  startPairing,
  type PairingDeps,
} from './pairing.js';
import { createPairingMeta } from './pairing-state.js';
import { EXT_ID, fakeArea, fakeSession, testCrypto } from './test-helpers.js';
import { createTokenStore, TOKENS_KEY } from './tokens.js';

const REDIRECT = `https://${EXT_ID}.chromiumapp.org/pair`;
const CODE = 'c'.repeat(32);

function setup(answer: (url: URL) => string | undefined | Promise<never>) {
  const session = fakeSession();
  const local = fakeArea();
  const meta = createPairingMeta(local, testCrypto);
  const tokens = createTokenStore({ session, refresh: () => Promise.reject(new Error('unused')) });
  const exchange = vi.fn<PairingDeps['exchange']>(() =>
    Promise.resolve({ accessToken: 'a', refreshToken: 'r'.repeat(40), expiresIn: 900 }),
  );
  let launched: URL | undefined;
  const deps: PairingDeps = {
    extensionId: EXT_ID,
    appOrigin: 'https://app.autopilot.example',
    crypto: testCrypto,
    session,
    launchWebAuthFlow: async ({ url, interactive }) => {
      expect(interactive).toBe(true);
      launched = new URL(url);
      return answer(launched);
    },
    exchange,
    tokens,
    meta,
  };
  return { deps, session, exchange, local, meta, launched: () => launched };
}

const echo = (u: URL, over: Record<string, string> = {}) => {
  const r = new URL(u.searchParams.get('redirect_uri') ?? '');
  r.searchParams.set('code', CODE);
  r.searchParams.set('state', u.searchParams.get('state') ?? '');
  for (const [k, v] of Object.entries(over)) r.searchParams.set(k, v);
  return r.toString();
};

describe('pairing via launchWebAuthFlow (T-408 §4)', () => {
  it('opens the web pair page with S256 challenge, exact redirect and state', async () => {
    const { deps, launched, exchange, session } = setup((u) => echo(u));
    expect(await startPairing(deps)).toEqual({ ok: true });
    const u = launched();
    expect(`${u?.origin ?? ''}${u?.pathname ?? ''}`).toBe(
      'https://app.autopilot.example/extension/pair',
    );
    expect(u?.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(u?.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The code is exchanged with the verifier whose S256 hash was sent as the challenge.
    const [code, verifier] = exchange.mock.calls[0] ?? [];
    expect(code).toBe(CODE);
    expect(await challengeFor(testCrypto, verifier ?? '')).toBe(
      u?.searchParams.get('code_challenge'),
    );
    expect(session.data.has(TOKENS_KEY)).toBe(true);
    expect(session.data.has(PAIR_STATE_KEY)).toBe(false);
  });

  it('refuses a state mismatch and does not exchange', async () => {
    const { deps, exchange, session } = setup((u) => echo(u, { state: 'x'.repeat(43) }));
    expect(await startPairing(deps)).toEqual({ ok: false, reason: 'state_mismatch' });
    expect(exchange).not.toHaveBeenCalled();
    expect(session.data.size).toBe(0);
  });

  it('refuses a redirect to anywhere else', async () => {
    const { deps, exchange } = setup((u) =>
      echo(u).replace('chromiumapp.org/pair', 'chromiumapp.org/other'),
    );
    expect(await startPairing(deps)).toEqual({ ok: false, reason: 'bad_redirect' });
    expect(exchange).not.toHaveBeenCalled();
  });

  it('reports a cancelled window', async () => {
    const { deps } = setup(() => Promise.reject(new Error('The user did not approve access.')));
    expect(await startPairing(deps)).toEqual({ ok: false, reason: 'cancelled' });
    const { deps: d2 } = setup(() => undefined);
    expect(await startPairing(d2)).toEqual({ ok: false, reason: 'cancelled' });
  });

  it('reports a failed exchange without saving tokens', async () => {
    const { deps, session } = setup((u) => echo(u));
    const failing = { ...deps, exchange: () => Promise.reject(new Error('400')) };
    expect(await startPairing(failing)).toEqual({ ok: false, reason: 'exchange_failed' });
    expect(session.data.size).toBe(0);
  });

  it.each([
    ['not a url', 'bad_redirect'],
    [`https://evil.example/pair?code=${CODE}&state=S`, 'bad_redirect'],
    [`https://u:p@${EXT_ID}.chromiumapp.org/pair?code=${CODE}&state=S`, 'bad_redirect'],
    [`${REDIRECT}?code=${CODE}&state=T`, 'state_mismatch'],
    [`${REDIRECT}?error=access_denied&state=S`, 'denied'],
    [`${REDIRECT}?code=short&state=S`, 'bad_redirect'],
    [`${REDIRECT}?state=S`, 'bad_redirect'],
  ])('readRedirect(%s) -> %s', (url, reason) => {
    expect(readRedirect(url, REDIRECT, 'S')).toEqual({ ok: false, reason });
  });

  it('readRedirect accepts the exact redirect', () => {
    expect(readRedirect(`${REDIRECT}?code=${CODE}&state=S`, REDIRECT, 'S')).toEqual({
      ok: true,
      code: CODE,
    });
  });

  it('refuses a malformed extension id', () => {
    expect(() => redirectUriFor('evil.example/x')).toThrow();
  });
});
