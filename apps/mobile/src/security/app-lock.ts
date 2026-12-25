/**
 * The optional app lock (T-911 R10). Off by default. When on, the app asks for Face ID, Touch ID,
 * a fingerprint or the device passcode on a cold start and after LOCK_AFTER_MS in the background.
 * Locking also clears the in-memory server data (R1), so a locked app holds nothing to show.
 */
import { authenticateAsync } from 'expo-local-authentication';

export const LOCK_AFTER_MS = 5 * 60_000;

export interface AppLockDeps {
  enabled(): Promise<boolean>;
  /** The system prompt; resolves true only when the user passed it. */
  authenticate(): Promise<boolean>;
  /** Drops every cached server response (the app-client query cache). */
  clearCache(): void;
  now(): number;
}

export interface AppLock {
  isLocked(): boolean;
  subscribe(listener: (locked: boolean) => void): () => void;
  /** Cold start: locks when the setting is on. */
  start(): Promise<void>;
  onBackground(): void;
  onForeground(): Promise<void>;
  /** Shows the system prompt; resolves whether the app is now unlocked. */
  unlock(): Promise<boolean>;
}

export function createAppLock(deps: AppLockDeps): AppLock {
  let locked = false;
  let backgroundAt: number | null = null;
  const listeners = new Set<(locked: boolean) => void>();
  const set = (next: boolean) => {
    locked = next;
    for (const l of listeners) l(next);
  };
  const lock = () => {
    deps.clearCache();
    set(true);
  };

  return {
    isLocked: () => locked,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async start() {
      if (await deps.enabled()) lock();
    },
    onBackground() {
      backgroundAt ??= deps.now();
    },
    async onForeground() {
      const since = backgroundAt;
      backgroundAt = null;
      if (locked || since === null || deps.now() - since < LOCK_AFTER_MS) return;
      if (await deps.enabled()) lock();
    },
    async unlock() {
      if (!locked) return true;
      const ok = await deps.authenticate().catch(() => false);
      if (ok) set(false);
      return ok;
    },
  };
}

/** The system prompt, with the device passcode allowed as the fallback. */
export async function systemAuthenticate(): Promise<boolean> {
  const result = await authenticateAsync({
    promptMessage: 'Unlock Autopilot',
    disableDeviceFallback: false,
  });
  return result.success;
}
