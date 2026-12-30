/**
 * The only on-disk store the app writes (T-911 R2). It holds the refresh token, the pairing id,
 * the installation id and the T-910 rotation marker, as one item so a rotation is one atomic
 * write, plus the app-lock flag (R10, the one non-secret). Every item is WHEN_UNLOCKED_THIS_DEVICE_ONLY,
 * so it is never migrated to another device or backup. There is no generic setItem: only the typed
 * functions below exist, and what comes back is checked before the app uses it.
 */
import * as SecureStore from 'expo-secure-store';
import { z } from 'zod';
import type { Vault, VaultState } from '../session/ports';

/** The storage keys, all of them. Anything else is refused. */
export const STORE_KEYS = {
  session: 'ap.session.v1',
  /** Says a session is stored, so the reinstall check never reads the token (T-910 section 7). */
  present: 'ap.session.present.v1',
  appLock: 'ap.app_lock.v1',
  /** Says the system notification prompt was shown once (T-935 D1); the one other flag. */
  pushAsked: 'ap.push_asked.v1',
} as const;
type StoreKey = (typeof STORE_KEYS)[keyof typeof STORE_KEYS];
const KNOWN: ReadonlySet<string> = new Set(Object.values(STORE_KEYS));

const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const VaultStateSchema = z
  .object({
    // The same bounds the refresh route checks (contracts routes/auth.ts).
    refreshToken: z.string().min(32).max(256),
    pairingId: z.string().min(1).max(128),
    installationId: z.string().min(1).max(128),
    rotationStartedAt: z.number().int().nonnegative().optional(),
  })
  .strict();

export class UnknownStoreKeyError extends Error {
  constructor() {
    super('unknown secure-store key');
    this.name = 'UnknownStoreKeyError';
  }
}

/** The calls this module makes, so tests can stand in for the native store. */
export interface SecureStoreBackend {
  getItemAsync(key: string, options: SecureStore.SecureStoreOptions): Promise<string | null>;
  setItemAsync(key: string, value: string, options: SecureStore.SecureStoreOptions): Promise<void>;
  deleteItemAsync(key: string, options: SecureStore.SecureStoreOptions): Promise<void>;
}

/** Every call passes through here, so even a cast string cannot reach the native store. */
export function storeKey(key: string): StoreKey {
  if (!KNOWN.has(key)) throw new UnknownStoreKeyError();
  return key as StoreKey;
}

export function createSecureStore(backend: SecureStoreBackend = SecureStore) {
  const get = (key: StoreKey) => backend.getItemAsync(storeKey(key), OPTIONS);
  const set = (key: StoreKey, value: string) => backend.setItemAsync(storeKey(key), value, OPTIONS);
  const del = (key: StoreKey) => backend.deleteItemAsync(storeKey(key), OPTIONS);

  const vault: Vault = {
    async exists(): Promise<boolean> {
      return (await get(STORE_KEYS.present)) === '1';
    },
    async read(): Promise<VaultState | null> {
      const raw = await get(STORE_KEYS.session);
      if (raw === null) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return null;
      }
      const checked = VaultStateSchema.safeParse(parsed);
      // A stored value the app no longer understands is no session: the caller signs in again.
      if (!checked.success) return null;
      const { rotationStartedAt, ...rest } = checked.data;
      return rotationStartedAt === undefined ? rest : { ...rest, rotationStartedAt };
    },
    async write(state: VaultState): Promise<void> {
      const checked = VaultStateSchema.parse(state);
      await set(STORE_KEYS.session, JSON.stringify(checked));
      await set(STORE_KEYS.present, '1');
    },
    async clear(): Promise<void> {
      // The presence flag goes first, so a crash part way leaves "not stored", never a dangling flag.
      await del(STORE_KEYS.present);
      await del(STORE_KEYS.session);
    },
  };

  return {
    vault,
    async appLockEnabled(): Promise<boolean> {
      return (await get(STORE_KEYS.appLock)) === '1';
    },
    async setAppLock(on: boolean): Promise<void> {
      await (on ? set(STORE_KEYS.appLock, '1') : del(STORE_KEYS.appLock));
    },
    async pushAsked(): Promise<boolean> {
      return (await get(STORE_KEYS.pushAsked)) === '1';
    },
    async markPushAsked(): Promise<void> {
      await set(STORE_KEYS.pushAsked, '1');
    },
  };
}
