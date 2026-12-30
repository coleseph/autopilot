/**
 * Mobile app credentials (T-901, docs/design/T-901.md T1-T7): the mobile `PairingKind` over the
 * shared paired-device token logic, plus the device-bound refresh (T2b). Its own `aud`, `iss`,
 * refresh prefix and code namespace, so no extension credential works here and none of these works
 * for the extension.
 */
import {
  AppError,
  authMobileRefresh,
  MOBILE_ACCESS_TTL_S,
  MOBILE_PAIRING_CODE_TTL_S,
  MOBILE_PAIRING_MAX_AUTH_AGE_S,
  type DevicePublicJwk,
  type ExtensionTokenPair,
  type MobilePlatform,
} from '@autopilot/contracts';
import { isUsableP256Key, jwkThumbprint, verifyRefreshProof } from './dpop.js';
import { MOBILE_LATE_RETRY } from './limits.js';
import { assertNotLocked, recordFailure, RULES } from './lockout.js';
import {
  exchangePairingCode,
  rotatePairingRefresh,
  startPairingCode,
  verifyPairingAccess,
  type PairingKind,
} from './pairing-tokens.js';
import { MOBILE_AUDIENCE, type AuthServices } from './services.js';

export const MOBILE_KIND: PairingKind = {
  audience: 'mobile',
  jwtAudience: MOBILE_AUDIENCE,
  issuer: (s) => `${s.issuer}/mobile`,
  refreshPrefix: 'ap_mrt_',
  codeNamespace: 'mpair',
  accessTtlS: MOBILE_ACCESS_TTL_S,
  codeTtlS: MOBILE_PAIRING_CODE_TTL_S,
  refreshRule: RULES.mobileRefresh,
  lockDetail: 'mobile_refresh',
  events: {
    paired: 'auth.mobile.paired',
    replaced: 'auth.mobile.pairing_replaced',
    codeReuse: 'auth.mobile.code_reuse',
    refreshReuse: 'auth.mobile.refresh_reuse',
    refreshed: 'auth.mobile_refresh',
    revoked: 'auth.mobile.revoked',
    refreshRetry: 'auth.mobile.refresh_retry',
  },
  lateRetry: MOBILE_LATE_RETRY,
};

/** The exact URL a refresh proof's `htu` must name: this API's own refresh endpoint. */
export const mobileRefreshUrl = (s: AuthServices) => `${s.issuer}${authMobileRefresh.path}`;

const unauthenticated = () => new AppError('unauthenticated', 'Authentication required');

/**
 * Step 1 (web): approve a phone. The redirect must be one of the configured app links exactly, and
 * the sign-in no older than MOBILE_PAIRING_MAX_AUTH_AGE_S (T-901 section 2.2); a stale sign-in is
 * told to re-authenticate (`reauth`), not refused for good.
 */
export async function startMobilePairing(
  s: AuthServices,
  actor: { userId: string; authTime: number | undefined },
  input: { codeChallenge: string; redirectUri: string; deviceLabel: string },
): Promise<{ code: string; expiresIn: number }> {
  if (!(s.mobileRedirectUris ?? []).includes(input.redirectUri)) {
    throw new AppError('invalid_request', 'Redirect not allowed', [
      { path: 'redirectUri', code: 'not_allowed' },
    ]);
  }
  const nowS = Math.floor(s.now() / 1000);
  if (actor.authTime === undefined || nowS - actor.authTime > MOBILE_PAIRING_MAX_AUTH_AGE_S) {
    throw new AppError('step_up_required', 'Recent authentication required', [
      { path: 'authTime', code: 'reauth' },
    ]);
  }
  return startPairingCode(s, MOBILE_KIND, {
    userId: actor.userId,
    codeChallenge: input.codeChallenge,
    deviceLabel: input.deviceLabel,
  });
}

/** Step 2 (app): code, PKCE verifier and the public half of the device key, for tokens. */
export async function completeMobilePairing(
  s: AuthServices,
  input: {
    code: string;
    codeVerifier: string;
    installationId: string;
    devicePublicJwk: DevicePublicJwk;
    platform?: MobilePlatform | undefined;
  },
  traceId: string,
): Promise<ExtensionTokenPair> {
  // Checked before the code is taken: a key node cannot load is a client defect, not an attack.
  if (!isUsableP256Key(input.devicePublicJwk)) {
    throw new AppError('invalid_request', 'Pairing failed', [
      { path: 'devicePublicJwk', code: 'invalid_key' },
    ]);
  }
  return exchangePairingCode(s, MOBILE_KIND, {
    code: input.code,
    codeVerifier: input.codeVerifier,
    traceId,
    installationId: input.installationId,
    platform: input.platform,
    deviceKey: {
      jwk: input.devicePublicJwk,
      thumbprint: jwkThumbprint(input.devicePublicJwk),
    },
  });
}

/**
 * Rotates a mobile refresh token, only with a valid proof from the pairing's device key (T2b). A
 * missing, bad or replayed proof is refused, audited by reason only, counted per pairing, and
 * leaves the refresh token exactly as it was, so a thief cannot burn the phone's token.
 */
export function refreshMobile(
  s: AuthServices,
  refreshToken: string,
  proof: string | undefined,
  traceId: string,
): Promise<ExtensionTokenPair> {
  return rotatePairingRefresh(s, MOBILE_KIND, refreshToken, traceId, async (ctx) => {
    const key = await s.pairings.deviceKey(ctx);
    if (!key) return 'unknown';
    await assertNotLocked(s, RULES.mobileProof, key.pairingId);
    const verdict = await verifyRefreshProof(s.kv, proof, key, {
      htm: 'POST',
      htu: mobileRefreshUrl(s),
      nowSeconds: Math.floor(s.now() / 1000),
      refreshToken,
    });
    if (verdict.ok) return undefined;
    await s.audit.record({
      name: verdict.reason === 'replay' ? 'auth.mobile.proof_replay' : 'auth.mobile.proof_invalid',
      userId: ctx.userId,
      traceId,
      subjectId: key.pairingId,
      outcome: 'denied',
      detail: verdict.reason,
    });
    await recordFailure(s, RULES.mobileProof, key.pairingId, (seconds) =>
      s.audit.record({
        name: 'auth.lockout',
        userId: ctx.userId,
        traceId,
        outcome: 'denied',
        detail: `mobile_proof:${String(seconds)}s`,
      }),
    );
    throw unauthenticated();
  });
}

/** Verifies a mobile access token: `none` when it is not one, `inactive` when its pairing is gone. */
export const verifyMobileAccess = (s: AuthServices, token: string) =>
  verifyPairingAccess(s, MOBILE_KIND, token);
