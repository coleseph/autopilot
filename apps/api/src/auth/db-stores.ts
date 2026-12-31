/** Postgres-backed stores for the auth module (T-103), over @autopilot/db's tenant-scoped transactions. */
import { randomUUID } from 'node:crypto';
import { AppError } from '@autopilot/contracts';
import { uuidv7 } from '@autopilot/crypto';
import {
  auditEvents,
  createPairing,
  enqueueOutbox,
  findRefreshDeviceKey,
  findRefreshRef,
  recordSignInDevice,
  insertUser,
  redeemInvite,
  isPairingActive,
  keyedHash,
  listDevices,
  ownsActivePairing,
  revokePairing,
  rotateRefreshToken,
  readAccountStatus,
  readProviderUserId,
  setAuthLinkPending,
  findUserIdByWorkosId,
  getExtensionMinVersion,
  getMobileMinVersions,
  getNotBeforeFloors,
  type DataAccess,
  type Hmac,
  type Tx,
} from '@autopilot/db';
import { auditOrigin, currentOrigin } from '@autopilot/observability';
import type { DeviceStore } from './devices.js';
import { REFRESH_LIMITS_MS } from './limits.js';
import type { AuditSink, AuthEvent, Clock } from './types.js';
import type { IdentityStore, PairingStore } from './services.js';
import { InviteRequired } from './services.js';
import { createFloorGate, type FloorGate } from './not-before.js';
import { createExtensionVersionGate, type ExtensionVersionGate } from './extension-version.js';
import { createMobileVersionGate, type MobileVersionGate } from './mobile-version.js';

const asHmac = (b: Uint8Array) => b as Hmac;

/** Postgres aborted the transaction to break a deadlock (40P01) or a serialisation conflict (40001). */
const LOCK_CONFLICTS = new Set(['40P01', '40001']);

/**
 * T-910: two concurrent late retries in one family can deadlock (each holds its own row, then
 * wants the family). Postgres rolls one back, so nothing was rotated: answer 503 `unavailable`,
 * which the phone treats as transient and retries, never a 500 or a sign-out.
 */
export function lockConflictIsTransient(err: unknown): never {
  const code = (e: unknown): unknown =>
    e !== null && typeof e === 'object' && 'code' in e ? e.code : undefined;
  const cause = err !== null && typeof err === 'object' && 'cause' in err ? err.cause : undefined;
  const found = [code(err), code(cause)].find(
    (c) => typeof c === 'string' && LOCK_CONFLICTS.has(c),
  );
  if (found !== undefined) throw new AppError('unavailable', 'Try again shortly');
  throw err;
}

export function createDbIdentityStore(
  access: DataAccess,
  { PUBLIC_SIGNUP }: { PUBLIC_SIGNUP?: string | undefined },
): IdentityStore {
  const publicSignup = PUBLIC_SIGNUP === 'true';
  return {
    findUserId: (providerUserId) =>
      access.withSystemTx(
        {
          scope: 'auth_identity',
          reason: 'resolve provider identity to user',
          trace: currentOrigin(),
        },
        (tx) => findUserIdByWorkosId(tx, providerUserId),
      ),
    async createUser({ providerUserId, email, inviteHash }) {
      const id = uuidv7();
      await access.withUserTx(id, async (tx) => {
        await insertUser(tx, { id, workosUserId: providerUserId, email, verifiedAt: new Date() });
        // Thrown inside the transaction: the row above is rolled back.
        if (!publicSignup && !(inviteHash && (await redeemInvite(tx, inviteHash))))
          throw new InviteRequired();
      });
      return id;
    },
    setLinkPending: (userId, pending) =>
      access.withUserTx(userId, (tx) => setAuthLinkPending(tx, userId, pending)),
    accountStatus: (userId) => access.withUserTx(userId, (tx) => readAccountStatus(tx, userId)),
    providerUserIdOf: (userId) => access.withUserTx(userId, (tx) => readProviderUserId(tx, userId)),
  };
}

export function createDbPairingStore(access: DataAccess, now: Clock = Date.now): PairingStore {
  return {
    create: (input) => {
      const audience = input.audience ?? 'extension';
      const at = new Date(now());
      return access.withUserTx(input.userId, async (tx) => {
        const made = await createPairing(tx, {
          userId: input.userId,
          audience,
          ...(input.deviceKey ? { deviceKey: input.deviceKey } : {}),
          platform: input.platform,
          deviceLabel: input.deviceLabel,
          installationId: input.installationId,
          tokenHash: asHmac(input.tokenHash),
          ids: input.ids,
          now: at,
          absoluteMs: REFRESH_LIMITS_MS[audience].absoluteMs,
        });
        // T-901 part 3: every phone pairing sends the new-device notice, queued in the same
        // transaction, so a pairing can never exist without its notice.
        if (audience === 'mobile') {
          await enqueueOutbox(tx, {
            userId: input.userId,
            topic: 'notify.new_phone',
            payload: { userId: input.userId, pairedAtMs: at.getTime() },
            trace: currentOrigin(),
            idempotencyKey: `new_phone:${made.pairingId}`,
          });
        }
        return made;
      });
    },
    rotate: (input) => {
      const audience = input.audience ?? 'extension';
      return access
        .withUserTx(input.userId, (tx) =>
          rotateRefreshToken(tx, {
            audience,
            presentedHash: asHmac(input.presentedHash),
            nextHash: asHmac(input.nextHash),
            now: new Date(now()),
            ...REFRESH_LIMITS_MS[audience],
            notBefore: input.notBefore ?? null,
            ...(input.lateRetry ? { lateRetry: input.lateRetry } : {}),
          }),
        )
        .catch(lockConflictIsTransient);
    },
    refreshRef: (input) =>
      access.withUserTx(input.userId, (tx) =>
        findRefreshRef(tx, asHmac(input.presentedHash), input.audience),
      ),
    deviceKey: (input) =>
      access.withUserTx(input.userId, (tx) =>
        findRefreshDeviceKey(tx, asHmac(input.presentedHash), 'mobile'),
      ),
    list: async (userId) => {
      const rows = await access.withUserTx(userId, (tx) => listDevices(tx, new Date(now())));
      return rows.map((r) => ({
        pairingId: r.pairingId,
        kind: r.audience === 'mobile' ? ('phone' as const) : ('extension' as const),
        platform: r.platform,
        deviceLabel: r.deviceLabel,
        pairedAt: r.pairedAt.toISOString(),
        lastRefreshAt: r.lastRefreshAt.toISOString(),
      }));
    },
    ownsInTx: (tx, userId, pairingId) =>
      ownsActivePairing(tx as Tx, userId, pairingId, new Date(now())),
    revoke: (userId, pairingId) =>
      access.withUserTx(userId, (tx) => revokePairing(tx, userId, pairingId, new Date(now()))),
    isActive: (userId, pairingId) =>
      access.withUserTx(userId, (tx) => isPairingActive(tx, pairingId, new Date(now()))),
  };
}

/** Writes audit_events rows: in the user's scope when the account is known, else under audit_auth_anon. */
export function createDbAuditSink(access: DataAccess, pepper: Uint8Array | string): AuditSink {
  const row = (e: AuthEvent) => {
    const o = auditOrigin(e.name);
    return {
      userId: e.userId,
      actor: e.userId ? 'user' : 'anonymous',
      action: e.name,
      targetType: e.subjectId ? 'auth_subject' : null,
      targetId: e.subjectId ?? null,
      reason: [e.outcome, e.detail].filter(Boolean).join(':'),
      traceId: o.traceId,
      sessionId: o.sessionId,
      /** `e.ip` is already a coarse prefix (S2); only its keyed hash is stored. */
      ipHash: e.ip && e.ip !== 'unknown' ? keyedHash(pepper, e.ip) : null,
    };
  };
  return {
    async record(event) {
      // Resolved first, so a missing origin or session writes nothing at all.
      const values = row(event);
      if (event.userId) {
        await access.withUserTx(event.userId, async (tx) => {
          await tx.insert(auditEvents).values(values);
        });
        return;
      }
      await access.withSystemTx(
        { scope: 'audit_auth_anon', reason: event.name, trace: currentOrigin() },
        async (tx) => {
          await tx.insert(auditEvents).values(values);
        },
      );
    },
  };
}

/**
 * The bulk revocation floors read from `feature_flags` (T-510 CO-8 part 3), through the floor
 * gate's 15 s cache, in a read-only user-less app transaction (no audit row per read).
 */
export function createDbFloorGate(access: DataAccess, now: Clock = Date.now): FloorGate {
  return createFloorGate(() => access.withGlobalReadTx((tx) => getNotBeforeFloors(tx)), now);
}

/**
 * The minimum extension version read from `feature_flags` (T-510 CO-8 part 2a), through the gate's
 * 15 s cache, in the same read-only user-less transaction as the floors.
 */
export function createDbExtensionVersionGate(access: DataAccess): ExtensionVersionGate {
  return createExtensionVersionGate(() =>
    access.withGlobalReadTx((tx) => getExtensionMinVersion(tx)),
  );
}

/** The minimum phone-app version per platform (T-914), read like the extension's, same cache. */
export function createDbMobileVersionGate(access: DataAccess): MobileVersionGate {
  return createMobileVersionGate(() => access.withGlobalReadTx((tx) => getMobileMinVersions(tx)));
}

/**
 * Known devices and their notice (T-510 CO-21 D3, D6). The device row and the outbox message share
 * one user transaction: if the outbox write fails, the sign-in fails, so no notice is skipped.
 */
export function createDbDeviceStore(access: DataAccess): DeviceStore {
  return {
    recordSignIn(input) {
      return access.withUserTx(input.userId, async (tx) => {
        const outcome = await recordSignInDevice(tx, {
          userId: input.userId,
          deviceHash: input.deviceHash,
          signUp: input.signUp,
          now: input.now,
        });
        const trace = currentOrigin();
        if (outcome.kind === 'notify')
          await enqueueOutbox(tx, {
            userId: input.userId,
            topic: 'notify.new_sign_in',
            payload: {
              userId: input.userId,
              browser: input.browser,
              os: input.os,
              signedInAtMs: input.now.getTime(),
              others: outcome.others,
            },
            trace,
            idempotencyKey: `new_sign_in:${input.userId}:${randomUUID()}`,
          });
        if (outcome.kind === 'held')
          // One summary per window end: every device held in the same window shares the key.
          await enqueueOutbox(tx, {
            userId: input.userId,
            topic: 'notify.new_sign_in_summary',
            payload: { userId: input.userId },
            trace,
            idempotencyKey: `new_sign_in:summary:${input.userId}:${String(outcome.windowEndsAt.getTime())}`,
            availableAt: outcome.windowEndsAt,
          });
        return outcome.kind;
      });
    },
  };
}
