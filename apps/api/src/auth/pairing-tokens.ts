/**
 * Paired-device credentials, shared by the extension (T-103 section 4, TM-EXT-03) and the mobile
 * app (T-901, docs/design/T-901.md T1-T5). Our own tokens, never WorkOS tokens (ADR-0006): a
 * PKCE-bound one-time pairing code, a 15 minute ES256 access token, and a rotating opaque refresh
 * token with reuse detection. Each client is a `PairingKind`: its own `aud`, `iss`, refresh
 * prefix, code namespace and audit names, so a credential of one kind never works as the other.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AppError, type ExtensionTokenPair, type MobilePlatform } from '@autopilot/contracts';
import { keyedHash } from '@autopilot/db';
import { safeEqual } from './cookies.js';
import { signJwt, verifyJwt } from './jwt.js';
import { assertNotLocked, recordFailure, type LimitRule } from './lockout.js';
import type { AuthServices, DeviceKey, PairingAudience } from './services.js';
import type { AuthEvent, AuthEventName } from './types.js';

/** How long a verified "pairing is active" answer is cached (revoke latency bound, T-103 section 4). */
export const ACTIVE_CACHE_S = 30;
/** How long a used pairing code is remembered for replay detection. */
const USED_CODE_TTL_S = 15 * 60;

export interface PairingKind {
  readonly audience: PairingAudience;
  /** `aud` of this kind's access tokens. */
  readonly jwtAudience: string;
  /** `iss` of this kind's access tokens. */
  issuer(s: AuthServices): string;
  /** Refresh tokens start with this, then `<userId>.`; prefixes never overlap between kinds. */
  readonly refreshPrefix: string;
  /** KV namespace of one-time codes: an extension code cannot be exchanged as a mobile one. */
  readonly codeNamespace: string;
  readonly accessTtlS: number;
  readonly codeTtlS: number;
  readonly refreshRule: LimitRule;
  /** The `auth.lockout` detail prefix for refresh failures. */
  readonly lockDetail: string;
  readonly events: {
    readonly paired: AuthEventName;
    readonly replaced: AuthEventName;
    readonly codeReuse: AuthEventName;
    readonly refreshReuse: AuthEventName;
    readonly refreshed: AuthEventName;
    readonly revoked: AuthEventName;
    /** A late retry (T-910); only kinds with `lateRetry` have one. */
    readonly refreshRetry?: AuthEventName;
  };
  /** T-910 section 5.3: device-bound kinds only (the proof runs before rotation). */
  readonly lateRetry?: { readonly windowMs: number; readonly maxPerWindow: number };
}

export interface PairingClaims {
  readonly sub: string;
  readonly pid: string;
  readonly fam: string;
  readonly jti: string;
}

const denyTtl = (kind: PairingKind) => kind.accessTtlS + ACTIVE_CACHE_S;
const sha256b64u = (v: string) => createHash('sha256').update(v).digest('base64url');
export const hashRefresh = (s: AuthServices, token: string) =>
  keyedHash(s.secrets.refreshPepper, token);
const unauthenticated = (): never => {
  throw new AppError('unauthenticated', 'Authentication required');
};

function newRefreshToken(kind: PairingKind, userId: string): string {
  return `${kind.refreshPrefix}${userId}.${randomBytes(32).toString('base64url')}`;
}

/** The user id embedded in a refresh token, so the lookup runs inside that user's RLS scope. */
export function refreshTokenUser(token: string, prefix: string): string | null {
  if (!token.startsWith(prefix)) return null;
  const dot = token.indexOf('.');
  const id = token.slice(prefix.length, dot);
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

async function accessToken(
  s: AuthServices,
  kind: PairingKind,
  claims: { userId: string; pairingId: string; familyId: string },
): Promise<string> {
  const iat = Math.floor(s.now() / 1000);
  return signJwt(s.signer, {
    iss: kind.issuer(s),
    aud: kind.jwtAudience,
    sub: claims.userId,
    pid: claims.pairingId,
    fam: claims.familyId,
    jti: randomUUID(),
    iat,
    exp: iat + kind.accessTtlS,
  });
}

/** Writes the deny entry and drops the active cache, so the pairing's access tokens stop at once. */
async function deny(s: AuthServices, kind: PairingKind, pairingId: string): Promise<void> {
  await s.kv.set(`deny:pair:${pairingId}`, '1', denyTtl(kind));
  await s.kv.delete(`act:pair:${pairingId}`);
}

/** Step 1 (web): remember the PKCE challenge and hand back a one-time code. */
export async function startPairingCode(
  s: AuthServices,
  kind: PairingKind,
  input: { userId: string; codeChallenge: string; deviceLabel: string },
): Promise<{ code: string; expiresIn: number }> {
  const code = randomBytes(32).toString('base64url');
  await s.kv.set(
    `${kind.codeNamespace}:${sha256b64u(code)}`,
    JSON.stringify({ u: input.userId, c: input.codeChallenge, d: input.deviceLabel }),
    kind.codeTtlS,
  );
  return { code, expiresIn: kind.codeTtlS };
}

/** A used code presented again: revoke the pairing it created and audit at warning level. */
async function revokeOnCodeReuse(
  s: AuthServices,
  kind: PairingKind,
  codeHash: string,
  traceId: string,
): Promise<void> {
  const used = await s.kv.get(`used:${kind.codeNamespace}:${codeHash}`);
  if (used === null) return;
  const { u, p } = JSON.parse(used) as { u: string; p: string };
  await s.pairings.revoke(u, p);
  await s.kv.set(`deny:pair:${p}`, '1', denyTtl(kind));
  await s.kv.delete(`act:pair:${p}`);
  await s.audit.record({
    name: kind.events.codeReuse,
    userId: u,
    traceId,
    subjectId: p,
    outcome: 'denied',
    detail: 'warning',
  });
}

/** The install's older pairings, already revoked in the database, stop at once and are audited. */
async function denyReplaced(
  s: AuthServices,
  kind: PairingKind,
  replaced: readonly string[],
  who: { userId: string; traceId: string },
): Promise<void> {
  for (const old of replaced) {
    await deny(s, kind, old);
    await s.audit.record({
      name: kind.events.replaced,
      ...who,
      subjectId: old,
      outcome: 'ok',
    });
  }
}

/** Step 2 (device): exchange code plus PKCE verifier. The code is single use even when the verifier is wrong. */
export async function exchangePairingCode(
  s: AuthServices,
  kind: PairingKind,
  input: {
    code: string;
    codeVerifier: string;
    traceId: string;
    installationId?: string | undefined;
    deviceKey?: DeviceKey;
    platform?: MobilePlatform | undefined;
  },
): Promise<ExtensionTokenPair> {
  const { traceId } = input;
  const codeHash = sha256b64u(input.code);
  const raw = await s.kv.take(`${kind.codeNamespace}:${codeHash}`);
  const stored = raw ? (JSON.parse(raw) as { u: string; c: string; d: string }) : null;
  if (!stored) {
    await revokeOnCodeReuse(s, kind, codeHash, traceId);
    throw new AppError('invalid_request', 'Pairing failed');
  }
  if (!safeEqual(sha256b64u(input.codeVerifier), stored.c)) {
    throw new AppError('invalid_request', 'Pairing failed');
  }
  const refreshToken = newRefreshToken(kind, stored.u);
  // T-890: signed before anything is written. KMS can fail, and a refused sign-in must leave no
  // pairing behind and must not have revoked the install's older one.
  const ids = { pairingId: randomUUID(), familyId: randomUUID() };
  const signed = await accessToken(s, kind, { userId: stored.u, ...ids });
  // Only here, after the code was taken and the PKCE verifier matched, does the install's older
  // pairing get replaced, inside the same transaction.
  const { pairingId, replaced } = await s.pairings.create({
    ids,
    audience: kind.audience,
    ...(input.deviceKey ? { deviceKey: input.deviceKey, platform: input.platform } : {}),
    userId: stored.u,
    deviceLabel: stored.d,
    installationId: input.installationId,
    tokenHash: hashRefresh(s, refreshToken),
  });
  await denyReplaced(s, kind, replaced, { userId: stored.u, traceId });
  // Remember which pairing this code made, so a replay (the code leaked) revokes it (T-408).
  await s.kv.set(
    `used:${kind.codeNamespace}:${codeHash}`,
    JSON.stringify({ u: stored.u, p: pairingId }),
    USED_CODE_TTL_S,
  );
  await s.audit.record({
    name: kind.events.paired,
    userId: stored.u,
    traceId,
    subjectId: pairingId,
    outcome: 'ok',
  });
  return {
    accessToken: signed,
    refreshToken,
    expiresIn: kind.accessTtlS,
  };
}

/**
 * Runs before rotation (T-901 T2b): it may throw to refuse, and it must not write to the pairing.
 * 'unknown' means no pairing of this kind holds the token; the refresh then fails as invalid.
 */
export type BeforeRotate = (ctx: {
  userId: string;
  presentedHash: Uint8Array;
}) => Promise<'unknown' | undefined>;

/** The audit of a good rotation; a late retry (T-910) carries its gap in seconds, never a token. */
function refreshedEvent(
  kind: PairingKind,
  result: { readonly pairingId: string; readonly lateRetryGapMs?: number },
  userId: string,
  traceId: string,
): AuthEvent {
  const gap = result.lateRetryGapMs;
  const base = { userId, traceId, subjectId: result.pairingId, outcome: 'ok' as const };
  if (gap === undefined || kind.events.refreshRetry === undefined)
    return { ...base, name: kind.events.refreshed };
  return {
    ...base,
    name: kind.events.refreshRetry,
    detail: `gap:${String(Math.round(gap / 1000))}s`,
  };
}

/** Rotates a refresh token. Reuse revokes the whole family and is audited at warning level. */
export async function rotatePairingRefresh(
  s: AuthServices,
  kind: PairingKind,
  presented: string,
  traceId: string,
  beforeRotate?: BeforeRotate,
): Promise<ExtensionTokenPair> {
  const userId = refreshTokenUser(presented, kind.refreshPrefix);
  if (!userId) return unauthenticated();
  await assertNotLocked(s, kind.refreshRule, userId);
  const presentedHash = hashRefresh(s, presented);
  const invalid = async (): Promise<never> => {
    await recordFailure(s, kind.refreshRule, userId, (seconds) =>
      s.audit.record({
        name: 'auth.lockout',
        userId,
        traceId,
        outcome: 'denied',
        detail: `${kind.lockDetail}:${String(seconds)}s`,
      }),
    );
    return unauthenticated();
  };
  if ((await beforeRotate?.({ userId, presentedHash })) === 'unknown') return invalid();
  // T-890: signed before the rotation is written. If KMS failed after it, the client would still hold
  // the old refresh token, and its next try would look like a stolen one and revoke the device.
  const held = await s.pairings.refreshRef({ audience: kind.audience, userId, presentedHash });
  if (held === null) return invalid();
  const signed = await accessToken(s, kind, { userId, ...held });
  const next = newRefreshToken(kind, userId);
  const floor = (await s.floors?.())?.pairings ?? null;
  const result = await s.pairings.rotate({
    audience: kind.audience,
    userId,
    presentedHash,
    nextHash: hashRefresh(s, next),
    notBefore: floor === null ? null : new Date(floor * 1000),
    ...(kind.lateRetry ? { lateRetry: kind.lateRetry } : {}),
  });
  if (result.kind === 'invalid') return invalid();
  if (result.kind === 'reuse') {
    await s.kv.set(`deny:pair:${result.pairingId}`, '1', denyTtl(kind));
    await s.audit.record({
      name: kind.events.refreshReuse,
      userId,
      traceId,
      subjectId: result.pairingId,
      outcome: 'denied',
      detail: 'warning',
    });
    return unauthenticated();
  }
  await s.audit.record(refreshedEvent(kind, result, userId, traceId));
  return {
    accessToken: signed,
    refreshToken: next,
    expiresIn: kind.accessTtlS,
  };
}

/**
 * Verifies an access token of this kind. `none`: not a valid token of this kind at all (wrong
 * signature, `aud`, `iss` or expiry). `inactive`: a genuine token whose pairing was revoked,
 * floored or denied. Never throws on attacker input.
 */
export async function verifyPairingAccess(
  s: AuthServices,
  kind: PairingKind,
  token: string,
): Promise<{ kind: 'none' } | { kind: 'inactive' } | { kind: 'ok'; claims: PairingClaims }> {
  const claims = verifyJwt<PairingClaims & Record<string, unknown>>(token, s.verifierKeys, {
    audience: kind.jwtAudience,
    issuer: kind.issuer(s),
    nowSeconds: Math.floor(s.now() / 1000),
  });
  if (!claims || typeof claims.sub !== 'string' || typeof claims.pid !== 'string')
    return { kind: 'none' };
  // Bulk revocation (T-510 CO-8): tokens issued before the pairings floor stop at once.
  const floor = (await s.floors?.())?.pairings ?? null;
  if (floor !== null && (typeof claims.iat !== 'number' || claims.iat < floor))
    return { kind: 'inactive' };
  if ((await s.kv.get(`deny:pair:${claims.pid}`)) !== null) return { kind: 'inactive' };
  const cacheKey = `act:pair:${claims.pid}`;
  if ((await s.kv.get(cacheKey)) === null) {
    if (!(await s.pairings.isActive(claims.sub, claims.pid))) return { kind: 'inactive' };
    await s.kv.set(cacheKey, '1', ACTIVE_CACHE_S);
  }
  return {
    kind: 'ok',
    claims: { sub: claims.sub, pid: claims.pid, fam: claims.fam, jti: claims.jti },
  };
}

/** Revokes one device: the store row, then the deny set so access tokens stop at once. */
export async function revokePairedDevice(
  s: AuthServices,
  kinds: readonly PairingKind[],
  userId: string,
  pairingId: string,
  traceId: string,
): Promise<boolean> {
  const audience = await s.pairings.revoke(userId, pairingId);
  if (audience === null) return false;
  // Denied and audited as the pairing's own kind: a phone gets its TTL and `auth.mobile.revoked`.
  const kind = kinds.find((k) => k.audience === audience);
  if (!kind) throw new Error(`no pairing kind for audience ${audience}`);
  await deny(s, kind, pairingId);
  await s.audit.record({
    name: kind.events.revoked,
    userId,
    traceId,
    subjectId: pairingId,
    outcome: 'ok',
  });
  return true;
}
