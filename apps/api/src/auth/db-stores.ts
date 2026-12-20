/** Postgres-backed stores for the auth module (T-103), over @autopilot/db's tenant-scoped transactions. */
import { randomUUID } from 'node:crypto';
import { uuidv7 } from '@autopilot/crypto';
import {
  auditEvents,
  createPairing,
  insertUser,
  isPairingActive,
  keyedHash,
  listDevices,
  revokePairing,
  rotateRefreshToken,
  setAuthLinkPending,
  findUserIdByWorkosId,
  getExtensionMinVersion,
  getNotBeforeFloors,
  type DataAccess,
  type Hmac,
} from '@autopilot/db';
import { REFRESH_IDLE_MS, REFRESH_ABSOLUTE_MS } from './limits.js';
import type { AuditSink, AuthEvent, Clock } from './types.js';
import type { IdentityStore, PairingStore } from './services.js';
import { createFloorGate, type FloorGate } from './not-before.js';
import { createExtensionVersionGate, type ExtensionVersionGate } from './extension-version.js';

const asHmac = (b: Uint8Array) => b as Hmac;

export function createDbIdentityStore(access: DataAccess): IdentityStore {
  const trace = () => `auth:${randomUUID()}`;
  return {
    findUserId: (providerUserId) =>
      access.withSystemTx(
        { scope: 'auth_identity', reason: 'resolve provider identity to user', traceId: trace() },
        (tx) => findUserIdByWorkosId(tx, providerUserId),
      ),
    async createUser({ providerUserId, email }) {
      const id = uuidv7();
      await access.withUserTx(id, (tx) =>
        insertUser(tx, { id, workosUserId: providerUserId, email, verifiedAt: new Date() }),
      );
      return id;
    },
    setLinkPending: (userId, pending) =>
      access.withUserTx(userId, (tx) => setAuthLinkPending(tx, userId, pending)),
  };
}

export function createDbPairingStore(access: DataAccess, now: Clock = Date.now): PairingStore {
  return {
    create: (input) =>
      access.withUserTx(input.userId, (tx) =>
        createPairing(tx, {
          userId: input.userId,
          deviceLabel: input.deviceLabel,
          installationId: input.installationId,
          tokenHash: asHmac(input.tokenHash),
          now: new Date(now()),
          absoluteMs: REFRESH_ABSOLUTE_MS,
        }),
      ),
    rotate: (input) =>
      access.withUserTx(input.userId, (tx) =>
        rotateRefreshToken(tx, {
          presentedHash: asHmac(input.presentedHash),
          nextHash: asHmac(input.nextHash),
          now: new Date(now()),
          idleMs: REFRESH_IDLE_MS,
          absoluteMs: REFRESH_ABSOLUTE_MS,
          notBefore: input.notBefore ?? null,
        }),
      ),
    list: async (userId) => {
      const rows = await access.withUserTx(userId, (tx) => listDevices(tx, new Date(now())));
      return rows.map((r) => ({
        pairingId: r.pairingId,
        deviceLabel: r.deviceLabel,
        pairedAt: r.pairedAt.toISOString(),
        lastRefreshAt: r.lastRefreshAt.toISOString(),
      }));
    },
    revoke: (userId, pairingId) =>
      access.withUserTx(userId, (tx) => revokePairing(tx, userId, pairingId, new Date(now()))),
    isActive: (userId, pairingId) =>
      access.withUserTx(userId, (tx) => isPairingActive(tx, pairingId, new Date(now()))),
  };
}

/** Writes audit_events rows: in the user's scope when the account is known, else under audit_auth_anon. */
export function createDbAuditSink(access: DataAccess, pepper: string): AuditSink {
  const row = (e: AuthEvent) => ({
    userId: e.userId,
    actor: e.userId ? 'user' : 'anonymous',
    action: e.name,
    targetType: e.subjectId ? 'auth_subject' : null,
    targetId: e.subjectId ?? null,
    reason: [e.outcome, e.detail].filter(Boolean).join(':'),
    traceId: e.traceId,
    /** `e.ip` is already a coarse prefix (S2); only its keyed hash is stored. */
    ipHash: e.ip ? keyedHash(pepper, e.ip) : null,
  });
  return {
    async record(event) {
      if (event.userId) {
        await access.withUserTx(event.userId, async (tx) => {
          await tx.insert(auditEvents).values(row(event));
        });
        return;
      }
      await access.withSystemTx(
        { scope: 'audit_auth_anon', reason: event.name, traceId: event.traceId },
        async (tx) => {
          await tx.insert(auditEvents).values(row(event));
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
