/** The caller's active paired devices (T-901, T-931). Split from auth-repo.ts to keep that file under the line limit. */
import { and, gt, isNull, sql } from 'drizzle-orm';
import type { Tx } from './tx.js';
import { extensionPairings } from './schema/identity.js';

/** Same union as DeviceAudience in auth-repo.ts (kept here so the two files do not import each other). */
type DeviceAudience = 'extension' | 'mobile';

export interface DeviceSummary {
  readonly pairingId: string;
  readonly audience: DeviceAudience;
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
      audience: sql<DeviceAudience>`max(${extensionPairings.audience})`,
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
