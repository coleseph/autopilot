/**
 * Pairing via `chrome.identity.launchWebAuthFlow` (T-408 §4, replacing T-103's external
 * messaging so the manifest needs no externally_connectable).
 *
 * The browser returns the final redirect URL to the extension only when it is under
 * `https://<extension-id>.chromiumapp.org/`, so no website ever sees the code. The background
 * checks the redirect path and `state`, then exchanges the code with its PKCE verifier.
 */
import { challengeFor, randomToken, type CryptoLike } from './pkce.js';
import type { SessionStorageArea } from './chrome.js';
import type { PairingMeta } from './pairing-state.js';
import type { TokenPair, TokenStore } from './tokens.js';
import { ExtensionOutdatedError } from './api.js';

export const PAIR_STATE_KEY = 'pair.state';
const CODE = /^[A-Za-z0-9_-]{16,128}$/;

export type PairResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        'cancelled' | 'bad_redirect' | 'state_mismatch' | 'denied' | 'exchange_failed' | 'outdated';
    };

export interface PairingDeps {
  readonly extensionId: string;
  /** Web app origin that hosts /extension/pair. */
  readonly appOrigin: string;
  readonly crypto: CryptoLike;
  readonly session: SessionStorageArea;
  readonly launchWebAuthFlow: (opts: {
    url: string;
    interactive: boolean;
  }) => Promise<string | undefined>;
  readonly exchange: (code: string, verifier: string, installationId: string) => Promise<TokenPair>;
  readonly tokens: TokenStore;
  readonly meta: PairingMeta;
}

export function redirectUriFor(extensionId: string): string {
  if (!/^[a-p]{32}$/.test(extensionId)) throw new Error('bad extension id');
  return `https://${extensionId}.chromiumapp.org/pair`;
}

export function pairUrl(
  appOrigin: string,
  redirectUri: string,
  challenge: string,
  state: string,
  reconnect?: { readonly deviceLabel: string | null },
): string {
  const u = new URL('/extension/pair', appOrigin);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('state', state);
  // Display hints for the approval page only; neither is trusted or changes what it checks.
  if (reconnect !== undefined) {
    u.searchParams.set('prompt', 'reconnect');
    if (reconnect.deviceLabel !== null) u.searchParams.set('device_label', reconnect.deviceLabel);
  }
  return u.toString();
}

/** Reads `code` from the redirect, or a failure reason. Pure. */
export function readRedirect(
  redirected: string,
  redirectUri: string,
  expectedState: string,
):
  { ok: true; code: string } | { ok: false; reason: 'bad_redirect' | 'state_mismatch' | 'denied' } {
  let u: URL;
  try {
    u = new URL(redirected);
  } catch {
    return { ok: false, reason: 'bad_redirect' };
  }
  if (`${u.origin}${u.pathname}` !== redirectUri || u.username !== '' || u.password !== '') {
    return { ok: false, reason: 'bad_redirect' };
  }
  if (u.searchParams.get('state') !== expectedState) return { ok: false, reason: 'state_mismatch' };
  if (u.searchParams.has('error')) return { ok: false, reason: 'denied' };
  const code = u.searchParams.get('code');
  if (code === null || !CODE.test(code)) return { ok: false, reason: 'bad_redirect' };
  return { ok: true, code };
}

export async function startPairing(deps: PairingDeps): Promise<PairResult> {
  const redirectUri = redirectUriFor(deps.extensionId);
  const verifier = randomToken(deps.crypto);
  const state = randomToken(deps.crypto);
  const challenge = await challengeFor(deps.crypto, verifier);
  await deps.session.set({ [PAIR_STATE_KEY]: state });
  const installationId = await deps.meta.installationId();
  const before = await deps.meta.state(await deps.tokens.isPaired());
  const reconnect =
    before.state === 'session_ended' || before.state === 'revoked'
      ? { deviceLabel: before.deviceLabel }
      : undefined;
  try {
    let redirected: string | undefined;
    try {
      redirected = await deps.launchWebAuthFlow({
        url: pairUrl(deps.appOrigin, redirectUri, challenge, state, reconnect),
        interactive: true,
      });
    } catch {
      return { ok: false, reason: 'cancelled' };
    }
    if (redirected === undefined) return { ok: false, reason: 'cancelled' };
    const stored = (await deps.session.get(PAIR_STATE_KEY))[PAIR_STATE_KEY];
    const read = readRedirect(redirected, redirectUri, typeof stored === 'string' ? stored : '');
    if (!read.ok) return read;
    let pair: TokenPair;
    try {
      pair = await deps.exchange(read.code, verifier, installationId);
    } catch (err) {
      if (err instanceof ExtensionOutdatedError) return { ok: false, reason: 'outdated' };
      return { ok: false, reason: 'exchange_failed' };
    }
    await deps.tokens.save(pair);
    await deps.meta.markPaired(before.deviceLabel ?? undefined);
    return { ok: true };
  } finally {
    await deps.session.remove(PAIR_STATE_KEY);
  }
}
