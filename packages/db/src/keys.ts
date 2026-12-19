/**
 * WrappedKeyStore over users.wrapped_dek (T-104), for @autopilot/crypto's
 * UserKeyring. Each call is its own short transaction under the user's RLS
 * scope; KMS calls happen in the keyring, outside any transaction.
 */
import type { StoredKey, WrappedKey, WrappedKeyStore } from '@autopilot/crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { DataAccess } from './access.js';
import { users } from './schema/identity.js';

export function createWrappedKeyStore(access: Pick<DataAccess, 'withUserTx'>): WrappedKeyStore {
  const load = (userId: string) =>
    access.withUserTx(userId, async (tx) => {
      const [row] = await tx
        .select({ wrappedDek: users.wrappedDek, dekVersion: users.dekVersion })
        .from(users)
        .where(eq(users.id, userId));
      return row?.wrappedDek ? { wrappedDek: row.wrappedDek, dekVersion: row.dekVersion } : null;
    });
  return {
    load,
    saveIfAbsent: async (userId, key) => {
      await access.withUserTx(userId, (tx) =>
        tx
          .update(users)
          .set({ wrappedDek: key.wrappedDek, dekVersion: key.dekVersion })
          .where(and(eq(users.id, userId), isNull(users.wrappedDek))),
      );
      const stored = await load(userId);
      if (stored === null) throw new Error(`user ${userId} not found`);
      return stored;
    },
    replace: async (userId, key: StoredKey) => {
      await access.withUserTx(userId, (tx) =>
        tx
          .update(users)
          .set({ wrappedDek: key.wrappedDek, dekVersion: key.dekVersion })
          .where(eq(users.id, userId)),
      );
    },
    // Crypto-shred: the only copy of the wrapped DEK outside backups is gone.
    destroy: async (userId) => {
      await access.withUserTx(userId, (tx) =>
        tx
          .update(users)
          .set({ wrappedDek: null as WrappedKey | null })
          .where(eq(users.id, userId)),
      );
    },
  };
}
