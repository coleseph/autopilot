/**
 * Repositories for authentication state (T-103). SQL lives here; apps/api calls
 * these through withUserTx / withSystemTx and never builds its own queries.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { and, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { Tx } from './tx.js';
import { extensionPairings, users, type DevicePublicJwk } from './schema/identity.js';
import type { Hmac } from './schema/columns.js';
import { pushSubscriptions } from './schema/platform.js';

/** A rotated refresh token may be presented again for this long (network-drop retry). */
export const REFRESH_GRACE_MS = 10_000;
/** Lifetime of an unused sibling issued during the grace window. */
const SIBLING_TTL_MS = 60_000;

/** Which client a pairing belongs to (T-901): both live in extension_pairings. */
export type PairingAudience = 'extension' | 'mobile';

/** A phone's hardware key (T-901 T2b). Required for a mobile pairing, absent for the extension. */
export interface PairingDeviceKey {
  readonly jwk: DevicePublicJwk;
  /** RFC 7638 thumbprint of `jwk`. */
  readonly thumbprint: string;
}

export interface NewPairing {
  readonly userId: string;
  /** Defaults to 'extension'. */
  readonly audience?: PairingAudience;
  readonly deviceKey?: PairingDeviceKey;
  /** The phone's operating system, when its build says (T-931). Mobile pairings only. */
  readonly platform?: 'ios' | 'android' | undefined;
  readonly deviceLabel: string;
  /** Install id from the extension (T-726); a re-pair from the same install replaces the old pairing. */
  readonly installationId?: string | undefined;
  readonly tokenHash: Hmac;
  readonly now: Date;
  /** Absolute family lifetime (30 days). */
  readonly absoluteMs: number;
}

export interface PairingRef {
  readonly pairingId: string;
  readonly familyId: string;
  /** Pairings of the same user and install that this one replaced (revoked in the same transaction). */
  readonly replaced: readonly string[];
}

export type RotateResult =
  | {
      readonly kind: 'ok';
      readonly userId: string;
      readonly pairingId: string;
      readonly familyId: string;
      /** Set when this was a late retry (T-910): ms since the presented token was first used. */
      readonly lateRetryGapMs?: number;
    }
  | { readonly kind: 'reuse'; readonly userId: string; readonly pairingId: string }
  | { readonly kind: 'invalid' };

export interface RotateInput {
  /** The endpoint's audience; a token of another audience is invalid there. Defaults to 'extension'. */
  readonly audience?: PairingAudience;
  readonly presentedHash: Hmac;
  readonly nextHash: Hmac;
  readonly now: Date;
  /** Idle limit per refresh token (7 days). */
  readonly idleMs: number;
  /** Absolute family limit measured from pairing creation (30 days). */
  readonly absoluteMs: number;
  /** Bulk revocation floor (T-510 CO-8): a pairing created before it can no longer refresh. */
  readonly notBefore?: Date | null;
  /**
   * T-910 section 5.3, device-bound (mobile) tokens only, and only after the device proof passed:
   * a used token presented again after the grace, whose successors were never used, is a lost
   * response and not a theft. Its unused successors are revoked and a fresh one is issued, at most
   * `maxPerWindow` times per family per `windowMs`. Absent: any such repeat is a reuse.
   */
  readonly lateRetry?: { readonly windowMs: number; readonly maxPerWindow: number };
}

/** Look up our user id for a provider user id. Runs only under the auth_identity scope; goes through app_auth_user_id(), which returns the id and nothing else. */
export async function findUserIdByWorkosId(tx: Tx, workosUserId: string): Promise<string | null> {
  const res = await tx.execute<{ id: string | null }>(
    sql`SELECT app_auth_user_id(${workosUserId}) AS id`,
  );
  return res.rows[0]?.id ?? null;
}

/** Create a user row for a verified sign-up. Runs inside withUserTx(newId). */
export async function insertUser(
  tx: Tx,
  input: { id: string; workosUserId: string; email: string; verifiedAt: Date },
): Promise<void> {
  await tx.insert(users).values({
    id: input.id,
    workosUserId: input.workosUserId,
    email: input.email,
    emailVerifiedAt: input.verifiedAt,
  });
}

export async function setAuthLinkPending(tx: Tx, userId: string, pending: boolean): Promise<void> {
  await tx.update(users).set({ authLinkPending: pending }).where(eq(users.id, userId));
}

export async function isAuthLinkPending(tx: Tx, userId: string): Promise<boolean> {
  const rows = await tx
    .select({ pending: users.authLinkPending })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0]?.pending ?? false;
}

export type AccountStatus = 'active' | 'disabled' | 'pending_deletion';

/**
 * The account's status for the principal step (T-810): one primary-key read, inside
 * withUserTx(userId). Null when the row is gone or marked deleted, so a credential that outlived its
 * account resolves to nobody. A status outside the CHECK list is read as 'disabled' (fail closed).
 */
export async function readAccountStatus(tx: Tx, userId: string): Promise<AccountStatus | null> {
  const rows = await tx
    .select({ status: users.status, deletedAt: users.deletedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const row = rows[0];
  if (!row || row.deletedAt !== null) return null;
  return row.status === 'active' || row.status === 'pending_deletion' ? row.status : 'disabled';
}

/**
 * The provider (WorkOS) user id of one of our users, or null when the row is gone. A phone principal
 * carries no provider id, so its session routes look it up here (T-906).
 */
export async function readProviderUserId(tx: Tx, userId: string): Promise<string | null> {
  const rows = await tx
    .select({ idp: users.workosUserId, deletedAt: users.deletedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const row = rows[0];
  return row && row.deletedAt === null ? row.idp : null;
}

/** First refresh token of a newly paired device. */
export async function createPairing(tx: Tx, input: NewPairing): Promise<PairingRef> {
  const audience = input.audience ?? 'extension';
  if ((audience === 'mobile') !== (input.deviceKey !== undefined)) {
    throw new Error('a mobile pairing needs a device key, and only a mobile pairing has one');
  }
  const pairingId = randomUUID();
  const familyId = randomUUID();
  await tx.insert(extensionPairings).values({
    userId: input.userId,
    tokenHash: input.tokenHash,
    refreshFamilyId: familyId,
    pairingId,
    deviceLabel: input.deviceLabel,
    installationId: input.installationId ?? null,
    audience,
    devicePublicJwk: input.deviceKey?.jwk ?? null,
    deviceKeyThumbprint: input.deviceKey?.thumbprint ?? null,
    platform: input.platform ?? null,
    expiresAt: new Date(input.now.getTime() + input.absoluteMs),
  });
  // Same transaction as the insert above, and only reached after the PKCE exchange succeeded:
  // the old pairing of this user's own install is revoked, or nothing is (T-726, D-24).
  const replaced =
    input.installationId === undefined
      ? []
      : await tx
          .update(extensionPairings)
          .set({ revokedAt: input.now })
          .where(
            and(
              eq(extensionPairings.userId, input.userId),
              eq(extensionPairings.installationId, input.installationId),
              eq(extensionPairings.audience, audience),
              ne(extensionPairings.pairingId, pairingId),
              isNull(extensionPairings.revokedAt),
            ),
          )
          .returning({ pairingId: extensionPairings.pairingId });
  const replacedIds = [
    ...new Set(replaced.flatMap((r) => (r.pairingId === null ? [] : [r.pairingId]))),
  ];
  await dropNativePush(tx, input.userId, replacedIds);
  return { pairingId, familyId, replaced: replacedIds };
}

/**
 * Rotate a refresh token (TM-EXT-03). Marks the presented row used and inserts
 * its successor in the caller's transaction. A row that was already used is
 * reuse: the whole family is revoked, except inside the grace window where a
 * short-lived sibling is issued instead (the first response may have been lost).
 */
export async function rotateRefreshToken(tx: Tx, input: RotateInput): Promise<RotateResult> {
  const found = await tx
    .select()
    .from(extensionPairings)
    .where(eq(extensionPairings.tokenHash, input.presentedHash))
    .limit(1)
    .for('update');
  const row = found[0];
  if (!row?.refreshFamilyId || !row.pairingId) return { kind: 'invalid' };
  if (row.audience !== (input.audience ?? 'extension')) return { kind: 'invalid' };
  if (row.revokedAt) {
    // T-910: a successor that a late retry revoked was never used by the device that retried, so
    // someone else holds it. Every other revocation covers the whole family. A grace sibling that
    // simply expired is not here: expiry never sets revoked_at, so it falls to the expiry check.
    if (input.lateRetry && !row.usedAt && (await familyLive(tx, row.refreshFamilyId))) {
      await revokeFamily(tx, row.refreshFamilyId, input.now);
      return { kind: 'reuse', userId: row.userId, pairingId: row.pairingId };
    }
    return { kind: 'invalid' };
  }
  const nowMs = input.now.getTime();
  const [head] = await tx
    .select({ createdAt: sql<Date>`min(${extensionPairings.createdAt})` })
    .from(extensionPairings)
    .where(eq(extensionPairings.refreshFamilyId, row.refreshFamilyId));
  const familyStart = head?.createdAt
    ? new Date(head.createdAt).getTime()
    : row.createdAt.getTime();
  const floor = input.notBefore?.getTime();
  const expired =
    (floor !== undefined && familyStart < floor) ||
    row.expiresAt.getTime() <= nowMs ||
    nowMs - familyStart > input.absoluteMs ||
    nowMs - row.createdAt.getTime() > input.idleMs;
  if (expired) return { kind: 'invalid' };
  const ref = { userId: row.userId, pairingId: row.pairingId, familyId: row.refreshFamilyId };
  if (row.usedAt) {
    if (nowMs - row.usedAt.getTime() <= REFRESH_GRACE_MS) {
      await insertSuccessor(tx, row, input, SIBLING_TTL_MS);
      return { kind: 'ok', ...ref };
    }
    const late = await lateRetry(tx, row, row.usedAt, input);
    if (late !== null) return { kind: 'ok', ...ref, lateRetryGapMs: late };
    await revokeFamily(tx, row.refreshFamilyId, input.now);
    return { kind: 'reuse', userId: row.userId, pairingId: row.pairingId };
  }
  await tx
    .update(extensionPairings)
    .set({ usedAt: input.now })
    .where(eq(extensionPairings.id, row.id));
  await insertSuccessor(tx, row, input, null);
  return { kind: 'ok', ...ref };
}

/** True while some token of the family is not revoked. */
async function familyLive(tx: Tx, familyId: string): Promise<boolean> {
  const live = await tx
    .select({ id: extensionPairings.id })
    .from(extensionPairings)
    .where(
      and(eq(extensionPairings.refreshFamilyId, familyId), isNull(extensionPairings.revokedAt)),
    )
    .limit(1);
  return live.length > 0;
}

/**
 * The T-910 late retry, or null when this repeat is a reuse. Every row of the family is locked
 * first, so a successor's first use racing this retry is serialised with it: either the use comes
 * first and this sees it (a reuse), or the successor is revoked here and its later use is a reuse.
 */
async function lateRetry(
  tx: Tx,
  row: typeof extensionPairings.$inferSelect,
  usedAt: Date,
  input: RotateInput,
): Promise<number | null> {
  const policy = input.lateRetry;
  const familyId = row.refreshFamilyId;
  const nowMs = input.now.getTime();
  const gapMs = nowMs - usedAt.getTime();
  if (!policy || !familyId || gapMs > policy.windowMs) return null;
  const family = await tx
    .select({
      id: extensionPairings.id,
      usedAt: extensionPairings.usedAt,
      revokedAt: extensionPairings.revokedAt,
    })
    .from(extensionPairings)
    .where(eq(extensionPairings.refreshFamilyId, familyId))
    .orderBy(extensionPairings.id)
    .for('update');
  // A successor was used: two holders have used this family.
  if (family.some((r) => r.id !== row.id && r.usedAt && r.usedAt.getTime() >= usedAt.getTime()))
    return null;
  // Each earlier late retry revoked its unused successors together, at one instant.
  const since = nowMs - policy.windowMs;
  const earlier = new Set(
    family.flatMap((r) =>
      !r.usedAt && r.revokedAt && r.revokedAt.getTime() > since ? [r.revokedAt.getTime()] : [],
    ),
  );
  if (earlier.size >= policy.maxPerWindow) return null;
  const unused = family.filter((r) => !r.usedAt && !r.revokedAt).map((r) => r.id);
  if (unused.length > 0)
    await tx
      .update(extensionPairings)
      .set({ revokedAt: input.now })
      .where(and(inArray(extensionPairings.id, unused), isNull(extensionPairings.revokedAt)));
  await insertSuccessor(tx, row, input, null);
  return gapMs;
}

async function insertSuccessor(
  tx: Tx,
  row: typeof extensionPairings.$inferSelect,
  input: RotateInput,
  ttlMs: number | null,
): Promise<void> {
  // The family's absolute end is carried forward; a sibling is additionally short-lived.
  const end = row.expiresAt.getTime();
  const expires = ttlMs === null ? end : Math.min(end, input.now.getTime() + ttlMs);
  await tx.insert(extensionPairings).values({
    userId: row.userId,
    tokenHash: input.nextHash,
    refreshFamilyId: row.refreshFamilyId,
    pairingId: row.pairingId,
    deviceLabel: row.deviceLabel,
    installationId: row.installationId,
    audience: row.audience,
    devicePublicJwk: row.devicePublicJwk,
    deviceKeyThumbprint: row.deviceKeyThumbprint,
    platform: row.platform,
    expiresAt: new Date(expires),
  });
}

/**
 * The device key a refresh token is bound to (T-901 T2b), read before the proof is checked. It
 * writes nothing and takes no lock, so a request with a bad proof leaves the token untouched. Used,
 * revoked and expired rows are returned too: rotation decides what they mean, after the proof.
 */
export async function findRefreshDeviceKey(
  tx: Tx,
  presentedHash: Hmac,
  audience: PairingAudience,
): Promise<(PairingDeviceKey & { readonly pairingId: string }) | null> {
  const [row] = await tx
    .select({
      pairingId: extensionPairings.pairingId,
      jwk: extensionPairings.devicePublicJwk,
      thumbprint: extensionPairings.deviceKeyThumbprint,
    })
    .from(extensionPairings)
    .where(
      and(eq(extensionPairings.tokenHash, presentedHash), eq(extensionPairings.audience, audience)),
    )
    .limit(1);
  if (!row?.pairingId || !row.jwk || !row.thumbprint) return null;
  return { pairingId: row.pairingId, jwk: row.jwk, thumbprint: row.thumbprint };
}

/**
 * T-934: a revoked pairing keeps no native push token. Every path that sets `revoked_at` on a whole
 * device calls this in the same transaction (the workers' loader also refuses a revoked pairing, so
 * a path that is missed still sends nothing). The user's row policy limits it to their own rows.
 */
export async function dropNativePush(
  tx: Tx,
  userId: string,
  pairingIds: readonly string[],
): Promise<void> {
  if (pairingIds.length === 0) return;
  await tx
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.userId, userId),
        inArray(pushSubscriptions.pairingId, [...pairingIds]),
      ),
    );
}

export async function revokeFamily(tx: Tx, familyId: string, now: Date): Promise<void> {
  // Columns are written out: drizzle drops the table qualifier in a single-table subquery.
  await tx.execute(sql`
    DELETE FROM push_subscriptions
     WHERE (user_id, pairing_id) IN (
       SELECT extension_pairings.user_id, extension_pairings.pairing_id FROM extension_pairings
        WHERE extension_pairings.refresh_family_id = ${familyId}
          AND extension_pairings.pairing_id IS NOT NULL)`);
  await tx
    .update(extensionPairings)
    .set({ revokedAt: now })
    .where(
      and(eq(extensionPairings.refreshFamilyId, familyId), isNull(extensionPairings.revokedAt)),
    );
}

/**
 * Revoke every token of one device. Returns the pairing's audience, so the caller audits and
 * denies it as that kind (T-901 part 3), or null when the user has no such active pairing.
 */
export async function revokePairing(
  tx: Tx,
  userId: string,
  pairingId: string,
  now: Date,
): Promise<PairingAudience | null> {
  const rows = await tx
    .update(extensionPairings)
    .set({ revokedAt: now })
    .where(
      and(
        eq(extensionPairings.userId, userId),
        eq(extensionPairings.pairingId, pairingId),
        isNull(extensionPairings.revokedAt),
      ),
    )
    .returning({ audience: extensionPairings.audience });
  const audience = rows[0]?.audience;
  if (audience === undefined) return null;
  if (audience !== 'extension' && audience !== 'mobile') {
    throw new Error(`unknown pairing audience ${audience}`);
  }
  await dropNativePush(tx, userId, [pairingId]);
  return audience;
}

export interface DeviceSummary {
  readonly pairingId: string;
  readonly audience: PairingAudience;
  readonly platform: 'ios' | 'android' | null;
  readonly deviceLabel: string;
  readonly pairedAt: Date;
  readonly lastRefreshAt: Date;
}

/** Active devices of the caller (RLS limits rows to the user already). */
export async function listDevices(tx: Tx, now: Date): Promise<DeviceSummary[]> {
  const rows = await tx
    .select({
      pairingId: extensionPairings.pairingId,
      deviceLabel: sql<string>`max(${extensionPairings.deviceLabel})`,
      // One pairing has one audience (createPairing never mixes them); max() only satisfies GROUP BY.
      audience: sql<PairingAudience>`max(${extensionPairings.audience})`,
      platform: sql<'ios' | 'android' | null>`max(${extensionPairings.platform})`,
      pairedAt: sql<Date>`min(${extensionPairings.createdAt})`,
      lastRefreshAt: sql<Date>`max(${extensionPairings.createdAt})`,
    })
    .from(extensionPairings)
    .where(and(isNull(extensionPairings.revokedAt), gt(extensionPairings.expiresAt, now)))
    .groupBy(extensionPairings.pairingId);
  return rows.flatMap((r) =>
    r.pairingId
      ? [
          {
            pairingId: r.pairingId,
            audience: r.audience,
            platform: r.platform,
            deviceLabel: r.deviceLabel,
            pairedAt: new Date(r.pairedAt),
            lastRefreshAt: new Date(r.lastRefreshAt),
          },
        ]
      : [],
  );
}

/**
 * The owner check for a device route: an active pairing of this user. The user filter is explicit,
 * not left to RLS alone, so a change to the transaction's role cannot make it a cross-user check.
 */
export async function ownsActivePairing(
  tx: Tx,
  userId: string,
  pairingId: string,
  now: Date,
): Promise<boolean> {
  const rows = await tx
    .select({ pairingId: extensionPairings.pairingId })
    .from(extensionPairings)
    .where(
      and(
        eq(extensionPairings.userId, userId),
        eq(extensionPairings.pairingId, pairingId),
        isNull(extensionPairings.revokedAt),
        gt(extensionPairings.expiresAt, now),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** True while the pairing exists, is not revoked and has an unexpired token. */
export async function isPairingActive(tx: Tx, pairingId: string, now: Date): Promise<boolean> {
  const rows = await tx
    .select({ id: extensionPairings.id })
    .from(extensionPairings)
    .where(
      and(
        eq(extensionPairings.pairingId, pairingId),
        isNull(extensionPairings.revokedAt),
        gt(extensionPairings.expiresAt, now),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Keyed hash (HMAC-SHA256 with a server pepper) for flag-H columns such as token_hash. */
export function keyedHash(pepper: Uint8Array | string, value: string): Hmac {
  return createHmac('sha256', pepper).update(value).digest() as unknown as Hmac;
}
