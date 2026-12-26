import * as SecureStore from 'expo-secure-store';
import {
  createSecureStore,
  STORE_KEYS,
  storeKey,
  UnknownStoreKeyError,
  type SecureStoreBackend,
} from './secure-store';

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'when-unlocked-this-device-only',
}));

const STATE = {
  refreshToken: 'r'.repeat(48),
  pairingId: 'pair-1',
  installationId: 'install-1',
};

function memoryBackend() {
  const items = new Map<string, string>();
  const calls: { op: string; key: string; accessible: unknown }[] = [];
  const backend: SecureStoreBackend = {
    getItemAsync(key, o) {
      calls.push({ op: 'get', key, accessible: o.keychainAccessible });
      return Promise.resolve(items.get(key) ?? null);
    },
    setItemAsync(key, value, o) {
      calls.push({ op: 'set', key, accessible: o.keychainAccessible });
      items.set(key, value);
      return Promise.resolve();
    },
    deleteItemAsync(key, o) {
      calls.push({ op: 'delete', key, accessible: o.keychainAccessible });
      items.delete(key);
      return Promise.resolve();
    },
  };
  return { items, calls, backend };
}

describe('secure store (T-911 R2)', () => {
  it('writes the session as one item with the this-device-only class, then reads it back', async () => {
    const m = memoryBackend();
    const { vault } = createSecureStore(m.backend);
    expect(await vault.exists()).toBe(false);
    await vault.write({ ...STATE, rotationStartedAt: 5 });
    expect(await vault.exists()).toBe(true);
    expect(await vault.read()).toEqual({ ...STATE, rotationStartedAt: 5 });
    expect([...m.items.keys()].sort()).toEqual([STORE_KEYS.session, STORE_KEYS.present].sort());
    expect(m.calls.every((c) => c.accessible === SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY)).toBe(
      true,
    );
  });

  it('exists() never reads the session item', async () => {
    const m = memoryBackend();
    const { vault } = createSecureStore(m.backend);
    await vault.write(STATE);
    m.calls.length = 0;
    await vault.exists();
    expect(m.calls).toEqual([expect.objectContaining({ op: 'get', key: STORE_KEYS.present })]);
  });

  it('clear() removes the presence flag first and then the session', async () => {
    const m = memoryBackend();
    const { vault } = createSecureStore(m.backend);
    await vault.write(STATE);
    m.calls.length = 0;
    await vault.clear();
    expect(m.calls.map((c) => c.key)).toEqual([STORE_KEYS.present, STORE_KEYS.session]);
    expect(m.items.size).toBe(0);
    expect(await vault.read()).toBeNull();
  });

  it.each([
    ['not JSON', '{'],
    ['an unknown field', JSON.stringify({ ...STATE, email: 'a@b.c' })],
    ['a short token', JSON.stringify({ ...STATE, refreshToken: 'x' })],
    [
      'a missing pairing id',
      JSON.stringify({ refreshToken: STATE.refreshToken, installationId: 'i' }),
    ],
  ])('reads %s back as no session', async (_name, raw) => {
    const m = memoryBackend();
    m.items.set(STORE_KEYS.session, raw);
    expect(await createSecureStore(m.backend).vault.read()).toBeNull();
  });

  it('refuses to write a value outside the schema', async () => {
    const m = memoryBackend();
    const { vault } = createSecureStore(m.backend);
    await expect(vault.write({ ...STATE, extra: 1 } as typeof STATE)).rejects.toThrow();
    expect(m.items.size).toBe(0);
  });

  it('keeps the app-lock flag as its own item', async () => {
    const m = memoryBackend();
    const store = createSecureStore(m.backend);
    expect(await store.appLockEnabled()).toBe(false);
    await store.setAppLock(true);
    expect(m.items.get(STORE_KEYS.appLock)).toBe('1');
    expect(await store.appLockEnabled()).toBe(true);
    await store.setAppLock(false);
    expect(m.items.has(STORE_KEYS.appLock)).toBe(false);
  });

  it('T-935 part 2: keeps "the system notification prompt was shown" as its own flag, never the token', async () => {
    const m = memoryBackend();
    const store = createSecureStore(m.backend);
    expect(await store.pushAsked()).toBe(false);
    await store.markPushAsked();
    expect(m.items.get(STORE_KEYS.pushAsked)).toBe('1');
    expect(await store.pushAsked()).toBe(true);
    expect([...m.items.keys()]).toEqual([STORE_KEYS.pushAsked]);
  });

  it('refuses any key it does not know, even a cast one', () => {
    expect(() => storeKey('profile.email')).toThrow(UnknownStoreKeyError);
    expect(storeKey(STORE_KEYS.appLock)).toBe(STORE_KEYS.appLock);
  });
});
