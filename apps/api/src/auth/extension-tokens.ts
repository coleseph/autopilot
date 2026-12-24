/**
 * Extension credentials (T-103 section 4, TM-EXT-03). Our own tokens, never
 * WorkOS tokens (ADR-0006): a PKCE-bound one-time pairing code, a 15 minute
 * ES256 access token, and a rotating opaque refresh token with reuse detection.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  AppError,
  EXTENSION_ACCESS_TTL_S,
  EXTENSION_PAIRING_CODE_TTL_S,
  type ExtensionTokenPair,
} from '@autopilot/contracts';
import { keyedHash } from '@autopilot/db';
import { safeEqual } from './cookies.js';
import { signJwt, verifyJwt } from './jwt.js';
import { assertNotLocked, recordFailure, RULES } from './lockout.js';
import { EXTENSION_AUDIENCE, type AuthServices } from './services.js';

const REFRESH_PREFIX = 'ap_rt_';
/** How long a verified "pairing is active" answer is cached (revoke latency bound, T-103 section 4). */
const ACTIVE_CACHE_S = 30;
const DENY_TTL_S = EXTENSION_ACCESS_TTL_S + ACTIVE_CACHE_S;

export interface ExtensionClaims {
  readonly sub: string;
  readonly pid: string;
  readonly fam: string;
  readonly jti: string;
}

const sha256b64u = (v: string) => createHash('sha256').update(v).digest('base64url');
const hashRefresh = (s: AuthServices, token: string) => keyedHash(s.secrets.refreshPepper, token);

function newRefreshToken(userId: string): string {
  return `${REFRESH_PREFIX}${userId}.${randomBytes(32).toString('base64url')}`;
}

/** The user id embedded in a refresh token, so the lookup runs inside that user's RLS scope. */
export function refreshTokenUser(token: string): string | null {
  if (!token.startsWith(REFRESH_PREFIX)) return null;
  const dot = token.indexOf('.');
  const id = token.slice(REFRESH_PREFIX.length, dot);
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

async function accessToken(
  s: AuthServices,
  claims: { userId: string; pairingId: string; familyId: string },
): Promise<string> {
  const iat = Math.floor(s.now() / 1000);
  return signJwt(s.signer, {
    iss: s.issuer,
    aud: EXTENSION_AUDIENCE,
    sub: claims.userId,
    pid: claims.pairingId,
    fam: claims.familyId,
    jti: randomUUID(),
    iat,
    exp: iat + EXTENSION_ACCESS_TTL_S,
  });
}

/** Step 1 (web, step-up route): remember the PKCE challenge and hand back a one-time code. */
export async function startPairing(
  s: AuthServices,
  input: { userId: string; codeChallenge: string; deviceLabel: string },
): Promise<{ code: string; expiresIn: number }> {
  const code = randomBytes(32).toString('base64url');
  await s.kv.set(
    `pair:${sha256b64u(code)}`,
    JSON.stringify({ u: input.userId, c: input.codeChallenge, d: input.deviceLabel }),
    EXTENSION_PAIRING_CODE_TTL_S,
  );
  return { code, expiresIn: EXTENSION_PAIRING_CODE_TTL_S };
}

/** How long a used pairing code is remembered for replay detection. */
const USED_CODE_TTL_S = 15 * 60;

/** A used code presented again: revoke the pairing it created and audit at warning level. */
async function revokeOnCodeReuse(
  s: AuthServices,
  codeHash: string,
  traceId: string,
): Promise<void> {
  const used = await s.kv.get(`used:pair:${codeHash}`);
  if (used === null) return;
  const { u, p } = JSON.parse(used) as { u: string; p: string };
  await s.pairings.revoke(u, p);
  await s.kv.set(`deny:pair:${p}`, '1', DENY_TTL_S);
  await s.kv.delete(`act:pair:${p}`);
  await s.audit.record({
    name: 'auth.extension.code_reuse',
    userId: u,
    traceId,
    subjectId: p,
    outcome: 'denied',
    detail: 'warning',
  });
}

/** Step 2 (extension): exchange code plus PKCE verifier. The code is single use even when the verifier is wrong. */
export async function completePairing(
  s: AuthServices,
  code: string,
  codeVerifier: string,
  traceId: string,
  installationId?: string,
): Promise<ExtensionTokenPair> {
  const codeHash = sha256b64u(code);
  const raw = await s.kv.take(`pair:${codeHash}`);
  const stored = raw ? (JSON.parse(raw) as { u: string; c: string; d: string }) : null;
  if (!stored) {
    await revokeOnCodeReuse(s, codeHash, traceId);
    throw new AppError('invalid_request', 'Pairing failed');
  }
  if (!safeEqual(sha256b64u(codeVerifier), stored.c)) {
    throw new AppError('invalid_request', 'Pairing failed');
  }
  const refreshToken = newRefreshToken(stored.u);
  // Only here, after the code was taken and the PKCE verifier matched (the code exists only after
  // a step-up), does the install's older pairing get replaced, inside the same transaction.
  const { pairingId, familyId, replaced } = await s.pairings.create({
    userId: stored.u,
    deviceLabel: stored.d,
    installationId,
    tokenHash: hashRefresh(s, refreshToken),
  });
  for (const old of replaced) {
    await s.kv.set(`deny:pair:${old}`, '1', DENY_TTL_S);
    await s.kv.delete(`act:pair:${old}`);
    await s.audit.record({
      name: 'auth.extension.pairing_replaced',
      userId: stored.u,
      traceId,
      subjectId: old,
      outcome: 'ok',
    });
  }
  // Remember which pairing this code made, so a replay (the code leaked) revokes it (T-408).
  await s.kv.set(
    `used:pair:${codeHash}`,
    JSON.stringify({ u: stored.u, p: pairingId }),
    USED_CODE_TTL_S,
  );
  await s.audit.record({
    name: 'auth.extension.paired',
    userId: stored.u,
    traceId,
    subjectId: pairingId,
    outcome: 'ok',
  });
  return {
    accessToken: await accessToken(s, { userId: stored.u, pairingId, familyId }),
    refreshToken,
    expiresIn: EXTENSION_ACCESS_TTL_S,
  };
}

/** Rotates a refresh token. Reuse revokes the whole family and is audited at warning level. */
export async function refresh(
  s: AuthServices,
  presented: string,
  traceId: string,
): Promise<ExtensionTokenPair> {
  const userId = refreshTokenUser(presented);
  const reject = (): never => {
    throw new AppError('unauthenticated', 'Authentication required');
  };
  if (!userId) return reject();
  await assertNotLocked(s, RULES.extensionRefresh, userId);
  const next = newRefreshToken(userId);
  const floor = (await s.floors?.())?.pairings ?? null;
  const result = await s.pairings.rotate({
    userId,
    presentedHash: hashRefresh(s, presented),
    nextHash: hashRefresh(s, next),
    notBefore: floor === null ? null : new Date(floor * 1000),
  });
  if (result.kind === 'invalid') {
    await recordFailure(s, RULES.extensionRefresh, userId, (seconds) =>
      s.audit.record({
        name: 'auth.lockout',
        userId,
        traceId,
        outcome: 'denied',
        detail: `extension_refresh:${String(seconds)}s`,
      }),
    );
    return reject();
  }
  if (result.kind === 'reuse') {
    await s.kv.set(`deny:pair:${result.pairingId}`, '1', DENY_TTL_S);
    await s.audit.record({
      name: 'auth.extension.refresh_reuse',
      userId,
      traceId,
      subjectId: result.pairingId,
      outcome: 'denied',
      detail: 'warning',
    });
    return reject();
  }
  await s.audit.record({
    name: 'auth.extension_refresh',
    userId,
    traceId,
    subjectId: result.pairingId,
    outcome: 'ok',
  });
  return {
    accessToken: await accessToken(s, result),
    refreshToken: next,
    expiresIn: EXTENSION_ACCESS_TTL_S,
  };
}

/** Verifies an access token and that its pairing is still active. Null for any defect. */
export async function verifyAccessToken(
  s: AuthServices,
  token: string,
): Promise<ExtensionClaims | null> {
  const claims = verifyJwt<ExtensionClaims & Record<string, unknown>>(token, s.verifierKeys, {
    audience: EXTENSION_AUDIENCE,
    issuer: s.issuer,
    nowSeconds: Math.floor(s.now() / 1000),
  });
  if (!claims || typeof claims.sub !== 'string' || typeof claims.pid !== 'string') return null;
  // Bulk revocation (T-510 CO-8): tokens issued before the pairings floor stop at once.
  const floor = (await s.floors?.())?.pairings ?? null;
  if (floor !== null && (typeof claims.iat !== 'number' || claims.iat < floor)) return null;
  if ((await s.kv.get(`deny:pair:${claims.pid}`)) !== null) return null;
  const cacheKey = `act:pair:${claims.pid}`;
  if ((await s.kv.get(cacheKey)) === null) {
    if (!(await s.pairings.isActive(claims.sub, claims.pid))) return null;
    await s.kv.set(cacheKey, '1', ACTIVE_CACHE_S);
  }
  return { sub: claims.sub, pid: claims.pid, fam: claims.fam, jti: claims.jti };
}

/**
 * Pairings revoked in bulk by another module (a deletion request): puts them in the deny set so
 * their access tokens stop at once instead of when the 30 s "active" cache lapses.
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
export async function revokeDevice(
  s: AuthServices,
  userId: string,
  pairingId: string,
  traceId: string,
): Promise<boolean> {
  const done = await s.pairings.revoke(userId, pairingId);
  if (!done) return false;
  await s.kv.set(`deny:pair:${pairingId}`, '1', DENY_TTL_S);
  await s.kv.delete(`act:pair:${pairingId}`);
  await s.audit.record({
    name: 'auth.extension.revoked',
    userId,
    traceId,
    subjectId: pairingId,
    outcome: 'ok',
  });
  return true;
}
