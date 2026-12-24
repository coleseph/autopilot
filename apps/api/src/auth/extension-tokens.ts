/**
 * Extension credentials (T-103 section 4, TM-EXT-03): the extension's `PairingKind` over the shared
 * paired-device token logic in ./pairing-tokens.ts (T-901 T2). Behaviour, token formats, KV keys and
 * audit names are exactly what they were before the split; test/auth/extension.test.ts pins them.
 */
import {
  EXTENSION_ACCESS_TTL_S,
  EXTENSION_PAIRING_CODE_TTL_S,
  MOBILE_ACCESS_TTL_S,
  type ExtensionTokenPair,
} from '@autopilot/contracts';
import { RULES } from './lockout.js';
import {
  ACTIVE_CACHE_S,
  exchangePairingCode,
  refreshTokenUser as tokenUser,
  revokePairedDevice,
  rotatePairingRefresh,
  startPairingCode,
  verifyPairingAccess,
  type PairingClaims,
  type PairingKind,
} from './pairing-tokens.js';
import { EXTENSION_AUDIENCE, type AuthServices } from './services.js';

export type ExtensionClaims = PairingClaims;

export const EXTENSION_KIND: PairingKind = {
  audience: 'extension',
  jwtAudience: EXTENSION_AUDIENCE,
  issuer: (s) => s.issuer,
  refreshPrefix: 'ap_rt_',
  codeNamespace: 'pair',
  accessTtlS: EXTENSION_ACCESS_TTL_S,
  codeTtlS: EXTENSION_PAIRING_CODE_TTL_S,
  refreshRule: RULES.extensionRefresh,
  lockDetail: 'extension_refresh',
  events: {
    paired: 'auth.extension.paired',
    replaced: 'auth.extension.pairing_replaced',
    codeReuse: 'auth.extension.code_reuse',
    refreshReuse: 'auth.extension.refresh_reuse',
    refreshed: 'auth.extension_refresh',
    revoked: 'auth.extension.revoked',
  },
};

/** The user id embedded in an extension refresh token. */
export const refreshTokenUser = (token: string) => tokenUser(token, EXTENSION_KIND.refreshPrefix);

/** Step 1 (web, step-up route): remember the PKCE challenge and hand back a one-time code. */
export const startPairing = (
  s: AuthServices,
  input: { userId: string; codeChallenge: string; deviceLabel: string },
) => startPairingCode(s, EXTENSION_KIND, input);

/** Step 2 (extension): exchange code plus PKCE verifier. The code is single use even when the verifier is wrong. */
export const completePairing = (
  s: AuthServices,
  code: string,
  codeVerifier: string,
  traceId: string,
  installationId?: string,
): Promise<ExtensionTokenPair> =>
  exchangePairingCode(s, EXTENSION_KIND, { code, codeVerifier, traceId, installationId });

/** Rotates a refresh token. Reuse revokes the whole family and is audited at warning level. */
export const refresh = (s: AuthServices, presented: string, traceId: string) =>
  rotatePairingRefresh(s, EXTENSION_KIND, presented, traceId);

/** Verifies an access token and that its pairing is still active. Null for any defect. */
export async function verifyAccessToken(
  s: AuthServices,
  token: string,
): Promise<ExtensionClaims | null> {
  const r = await verifyPairingAccess(s, EXTENSION_KIND, token);
  return r.kind === 'ok' ? r.claims : null;
}

/** Long enough to outlive any access token of either kind, plus the active cache. */
const DENY_TTL_S = Math.max(EXTENSION_ACCESS_TTL_S, MOBILE_ACCESS_TTL_S) + ACTIVE_CACHE_S;

/**
 * Pairings revoked in bulk by another module (a deletion request): puts them in the deny set so
 * their access tokens stop at once instead of when the 30 s "active" cache lapses.
 * Covers mobile pairings too (T-901): they share the deny set.
 */
export async function denyPairings(
  s: Pick<AuthServices, 'kv'>,
  pairingIds: readonly string[],
): Promise<void> {
  for (const id of pairingIds) {
    await s.kv.set(`deny:pair:${id}`, '1', DENY_TTL_S);
    await s.kv.delete(`act:pair:${id}`);
  }
}

/** Revokes one device: the store row, then the deny set so access tokens stop at once. */
export const revokeDevice = (s: AuthServices, userId: string, pairingId: string, traceId: string) =>
  revokePairedDevice(s, EXTENSION_KIND, userId, pairingId, traceId);
