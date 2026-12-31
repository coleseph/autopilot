/** In-memory IdentityStore and PairingStore for tests and local development. Semantics match packages/db auth-repo. */
import { InviteRequired } from './services.js';
import { randomUUID } from 'node:crypto';
import type { DeviceSummary, MobilePlatform } from '@autopilot/contracts';
import type { AccountStatus } from '@autopilot/db';
import { uuidv7 } from '@autopilot/crypto';
import { NEW_DEVICE_NOTICES_PER_HOUR, NEW_DEVICE_WINDOW_MS } from '@autopilot/db';
import type { DeviceStore, SignInDeviceKind } from './devices.js';
import type { Clock } from './types.js';
import { REFRESH_LIMITS_MS } from './limits.js';
import type {
  DeviceKey,
  IdentityStore,
  PairingAudience,
  PairingStore,
  RotateOutcome,
} from './services.js';

export class MemoryIdentities implements IdentityStore {
  readonly byProvider = new Map<string, string>();
  readonly pending = new Set<string>();
  /** Status overrides; a user not listed is 'active'. */
  readonly status = new Map<string, AccountStatus>();
  /** Users whose row is gone (the deletion engine ran). */
  readonly deleted = new Set<string>();

  findUserId(providerUserId: string): Promise<string | null> {
    return Promise.resolve(this.byProvider.get(providerUserId) ?? null);
  }

  /** T-991: false makes this store need an invitation, as the database store does. */
  publicSignup = true;
  /** Live invitation hashes, as hex. */
  readonly invites = new Set<string>();

  createUser(input: {
    providerUserId: string;
    inviteHash?: Uint8Array | undefined;
  }): Promise<string> {
    const hex = input.inviteHash && Buffer.from(input.inviteHash).toString('hex');
    if (!this.publicSignup && !(hex !== undefined && this.invites.delete(hex)))
      return Promise.reject(new InviteRequired());
    const id = uuidv7();
    this.byProvider.set(input.providerUserId, id);
    return Promise.resolve(id);
  }

  setLinkPending(userId: string, pending: boolean): Promise<void> {
    if (pending) this.pending.add(userId);
    else this.pending.delete(userId);
    return Promise.resolve();
  }

  accountStatus(userId: string): Promise<AccountStatus | null> {
    if (this.deleted.has(userId)) return Promise.resolve(null);
    return Promise.resolve(this.status.get(userId) ?? 'active');
  }

  providerUserIdOf(userId: string): Promise<string | null> {
    if (this.deleted.has(userId)) return Promise.resolve(null);
    for (const [idp, id] of this.byProvider) if (id === userId) return Promise.resolve(idp);
    return Promise.resolve(null);
  }
}

interface Row {
  /** Absent means 'extension' (older test fixtures push rows directly). */
  audience?: PairingAudience;
  deviceKey?: DeviceKey;
  platform?: MobilePlatform;
  userId: string;
  installationId?: string;
  hash: string;
  familyId: string;
  pairingId: string;
  label: string;
  createdAt: number;
  expiresAt: number;
  usedAt?: number;
  revokedAt?: number;
}

const GRACE_MS = 10_000;
const SIBLING_TTL_MS = 60_000;
const audienceOf = (r: Row): PairingAudience => r.audience ?? 'extension';

export class MemoryPairings implements PairingStore {
  readonly rows: Row[] = [];
  /** The notices the DB store queues with a phone pairing (T-901 part 3), kept instead of written. */
  readonly outbox: {
    topic: 'notify.new_phone';
    payload: { userId: string; pairedAtMs: number };
  }[] = [];
  constructor(private readonly now: Clock = Date.now) {}

  create(input: {
    audience?: PairingAudience;
    deviceKey?: DeviceKey;
    platform?: MobilePlatform | undefined;
    userId: string;
    deviceLabel: string;
    installationId?: string | undefined;
    tokenHash: Uint8Array;
    ids?: { readonly pairingId: string; readonly familyId: string };
  }) {
    const audience = input.audience ?? 'extension';
    if ((audience === 'mobile') !== (input.deviceKey !== undefined))
      return Promise.reject(new Error('a mobile pairing needs a device key, and only it has one'));
    const { pairingId, familyId } = input.ids ?? {
      pairingId: randomUUID(),
      familyId: randomUUID(),
    };
    const t = this.now();
    const replaced = new Set<string>();
    if (input.installationId !== undefined) {
      for (const r of this.rows) {
        if (
          r.userId === input.userId &&
          r.installationId === input.installationId &&
          audienceOf(r) === audience &&
          r.revokedAt === undefined
        ) {
          r.revokedAt = t;
          replaced.add(r.pairingId);
        }
      }
    }
    this.rows.push({
      audience,
      ...(input.deviceKey ? { deviceKey: input.deviceKey } : {}),
      ...(input.platform ? { platform: input.platform } : {}),
      userId: input.userId,
      ...(input.installationId === undefined ? {} : { installationId: input.installationId }),
      hash: Buffer.from(input.tokenHash).toString('hex'),
      familyId,
      pairingId,
      label: input.deviceLabel,
      createdAt: t,
      expiresAt: t + REFRESH_LIMITS_MS[audience].absoluteMs,
    });
    if (audience === 'mobile')
      this.outbox.push({
        topic: 'notify.new_phone',
        payload: { userId: input.userId, pairedAtMs: t },
      });
    return Promise.resolve({ pairingId, familyId, replaced: [...replaced] });
  }

  rotate(input: {
    audience?: PairingAudience;
    userId: string;
    presentedHash: Uint8Array;
    nextHash: Uint8Array;
    notBefore?: Date | null;
    lateRetry?: { readonly windowMs: number; readonly maxPerWindow: number };
  }): Promise<RotateOutcome> {
    const t = this.now();
    const audience = input.audience ?? 'extension';
    const hash = Buffer.from(input.presentedHash).toString('hex');
    const row = this.rows.find((r) => r.hash === hash && r.userId === input.userId);
    if (!row || audienceOf(row) !== audience) return Promise.resolve({ kind: 'invalid' });
    const family = this.rows.filter((r) => r.familyId === row.familyId);
    if (row.revokedAt !== undefined) {
      // T-910: a successor a late retry revoked, presented again, means a second holder.
      if (input.lateRetry && row.usedAt === undefined && family.some((r) => !r.revokedAt)) {
        for (const r of family) r.revokedAt ??= t;
        return Promise.resolve({ kind: 'reuse', userId: row.userId, pairingId: row.pairingId });
      }
      return Promise.resolve({ kind: 'invalid' });
    }
    if (row.expiresAt <= t || t - row.createdAt > REFRESH_LIMITS_MS[audience].idleMs)
      return Promise.resolve({ kind: 'invalid' });
    // Bulk revocation floor (T-510 CO-8): the pairing started with its family's first row.
    const familyStart = Math.min(
      ...this.rows.filter((r) => r.familyId === row.familyId).map((r) => r.createdAt),
    );
    if (input.notBefore && familyStart < input.notBefore.getTime())
      return Promise.resolve({ kind: 'invalid' });
    const successor = (ttl: number | null) => {
      const rest = { ...row };
      delete rest.usedAt;
      this.rows.push({
        ...rest,
        hash: Buffer.from(input.nextHash).toString('hex'),
        createdAt: t,
        expiresAt: ttl === null ? row.expiresAt : Math.min(row.expiresAt, t + ttl),
      });
    };
    const ref = { userId: row.userId, pairingId: row.pairingId, familyId: row.familyId };
    if (row.usedAt !== undefined) {
      if (t - row.usedAt <= GRACE_MS) {
        successor(SIBLING_TTL_MS);
        return Promise.resolve({ kind: 'ok', ...ref });
      }
      const gap = this.lateRetry(row, family, t, input.lateRetry);
      if (gap !== null) {
        successor(null);
        return Promise.resolve({ kind: 'ok', ...ref, lateRetryGapMs: gap });
      }
      for (const r of family) r.revokedAt ??= t;
      return Promise.resolve({ kind: 'reuse', userId: row.userId, pairingId: row.pairingId });
    }
    row.usedAt = t;
    successor(null);
    return Promise.resolve({ kind: 'ok', ...ref });
  }

  /** The T-910 late retry, as in packages/db rotateRefreshToken: the gap, or null for a reuse. */
  private lateRetry(
    row: { readonly usedAt?: number },
    family: { usedAt?: number; revokedAt?: number }[],
    t: number,
    policy: { readonly windowMs: number; readonly maxPerWindow: number } | undefined,
  ): number | null {
    const usedAt = row.usedAt;
    if (!policy || usedAt === undefined || t - usedAt > policy.windowMs) return null;
    if (family.some((r) => r !== row && r.usedAt !== undefined && r.usedAt >= usedAt)) return null;
    const earlier = new Set(
      family.flatMap((r) =>
        r.usedAt === undefined && r.revokedAt !== undefined && r.revokedAt > t - policy.windowMs
          ? [r.revokedAt]
          : [],
      ),
    );
    if (earlier.size >= policy.maxPerWindow) return null;
    for (const r of family) if (r.usedAt === undefined) r.revokedAt ??= t;
    return t - usedAt;
  }

  refreshRef(input: { audience: PairingAudience; userId: string; presentedHash: Uint8Array }) {
    const hash = Buffer.from(input.presentedHash).toString('hex');
    const row = this.rows.find(
      (r) => r.hash === hash && r.userId === input.userId && audienceOf(r) === input.audience,
    );
    return Promise.resolve(row ? { pairingId: row.pairingId, familyId: row.familyId } : null);
  }

  deviceKey(input: {
    userId: string;
    presentedHash: Uint8Array;
  }): Promise<(DeviceKey & { readonly pairingId: string }) | null> {
    const hash = Buffer.from(input.presentedHash).toString('hex');
    const row = this.rows.find(
      (r) => r.hash === hash && r.userId === input.userId && audienceOf(r) === 'mobile',
    );
    return Promise.resolve(row?.deviceKey ? { pairingId: row.pairingId, ...row.deviceKey } : null);
  }

  async ownsInTx(_tx: object, userId: string, pairingId: string): Promise<boolean> {
    return (await this.list(userId)).some((d) => d.pairingId === pairingId);
  }

  list(userId: string): Promise<DeviceSummary[]> {
    const t = this.now();
    const byPairing = new Map<string, Row[]>();
    for (const r of this.rows) {
      if (r.userId !== userId || r.revokedAt !== undefined || r.expiresAt <= t) continue;
      byPairing.set(r.pairingId, [...(byPairing.get(r.pairingId) ?? []), r]);
    }
    return Promise.resolve(
      [...byPairing].map(([pairingId, rs]) => ({
        pairingId,
        kind: rs[0] && audienceOf(rs[0]) === 'mobile' ? ('phone' as const) : ('extension' as const),
        platform: rs.find((r) => r.platform !== undefined)?.platform ?? null,
        deviceLabel: rs[0]?.label ?? '',
        pairedAt: new Date(Math.min(...rs.map((r) => r.createdAt))).toISOString(),
        lastRefreshAt: new Date(Math.max(...rs.map((r) => r.createdAt))).toISOString(),
      })),
    );
  }

  revoke(userId: string, pairingId: string): Promise<PairingAudience | null> {
    const t = this.now();
    let audience: PairingAudience | null = null;
    for (const r of this.rows) {
      if (r.userId === userId && r.pairingId === pairingId && r.revokedAt === undefined) {
        r.revokedAt = t;
        audience = audienceOf(r);
      }
    }
    return Promise.resolve(audience);
  }

  isActive(userId: string, pairingId: string): Promise<boolean> {
    const t = this.now();
    return Promise.resolve(
      this.rows.some(
        (r) =>
          r.userId === userId &&
          r.pairingId === pairingId &&
          r.revokedAt === undefined &&
          r.expiresAt > t,
      ),
    );
  }
}

interface DeviceRow {
  readonly hash: string;
  lastSeen: number;
  notifiedAt: number | null;
}

/**
 * In-memory DeviceStore for tests and local development. It follows `recordSignInDevice`'s rules
 * (sign-up silent, 5 notices per rolling hour, held rows reported as `others`) and keeps the queued
 * messages in `outbox` instead of writing them.
 */
export class MemoryDevices implements DeviceStore {
  readonly rows = new Map<string, DeviceRow[]>();
  readonly outbox: {
    topic: 'notify.new_sign_in' | 'notify.new_sign_in_summary';
    payload: unknown;
    availableAt?: Date;
  }[] = [];

  recordSignIn(input: Parameters<DeviceStore['recordSignIn']>[0]): Promise<SignInDeviceKind> {
    const now = input.now.getTime();
    const hash = Buffer.from(input.deviceHash).toString('hex');
    const rows = this.rows.get(input.userId) ?? [];
    this.rows.set(input.userId, rows);
    const seen = rows.find((r) => r.hash === hash);
    if (seen) {
      seen.lastSeen = now;
      return Promise.resolve('known');
    }
    if (input.signUp) {
      rows.push({ hash, lastSeen: now, notifiedAt: now });
      return Promise.resolve('sign_up');
    }
    const windowStart = now - NEW_DEVICE_WINDOW_MS;
    const recent = rows
      .map((r) => r.notifiedAt)
      .filter((t): t is number => t !== null && t > windowStart)
      .sort((a, b) => a - b);
    const row: DeviceRow = { hash, lastSeen: now, notifiedAt: null };
    rows.push(row);
    if (recent.length >= NEW_DEVICE_NOTICES_PER_HOUR) {
      const windowEndsAt = new Date((recent[0] ?? now) + NEW_DEVICE_WINDOW_MS);
      this.outbox.push({
        topic: 'notify.new_sign_in_summary',
        payload: { userId: input.userId },
        availableAt: windowEndsAt,
      });
      return Promise.resolve('held');
    }
    const held = rows.filter((r) => r !== row && r.notifiedAt === null);
    for (const r of [...held, row]) r.notifiedAt = now;
    this.outbox.push({
      topic: 'notify.new_sign_in',
      payload: {
        userId: input.userId,
        browser: input.browser,
        os: input.os,
        signedInAtMs: now,
        others: held.length,
      },
    });
    return Promise.resolve('notify');
  }
}
