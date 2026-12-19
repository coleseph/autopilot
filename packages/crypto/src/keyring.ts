/**
 * Per-user DEK lifecycle (T-104): provision on signup, unwrap with a TTL
 * cache, crypto-shred on deletion, rewrap when the wrapping key changes.
 * The DEK is generated and unwrapped by KMS under the environment data key
 * with encryption context { user_id, purpose: 'user_dek' }.
 */
import type { KeyManagementService } from './kms.js';
import { UserKey } from './user-key.js';

declare const wrappedBrand: unique symbol;
/** A DEK wrapped by KMS (users.wrapped_dek). */
export type WrappedKey = Uint8Array & { readonly [wrappedBrand]: true };

export interface StoredKey {
  readonly wrappedDek: WrappedKey;
  readonly dekVersion: number;
}

/** Persistence for wrapped DEKs; implemented by @autopilot/db. */
export interface WrappedKeyStore {
  load(userId: string): Promise<StoredKey | null>;
  /** Saves only if the user has no key yet; returns the key that is now stored. */
  saveIfAbsent(userId: string, key: StoredKey): Promise<StoredKey>;
  replace(userId: string, key: StoredKey): Promise<void>;
  destroy(userId: string): Promise<void>;
}

export class KeyUnavailableError extends Error {
  constructor(userId: string) {
    super(`no data key for user ${userId} (never provisioned or crypto-shredded)`);
    this.name = 'KeyUnavailableError';
  }
}

export interface KeyringOptions {
  readonly kms: KeyManagementService;
  /** KMS key that wraps DEKs (T-006 `alias/autopilot/<env>/data`). */
  readonly wrappingKeyId: string;
  readonly store: WrappedKeyStore;
  /** Cache lifetime; bounds how long another process may still hold a shredded key. Default 5 min. */
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

export const dekContext = (userId: string) => ({ user_id: userId, purpose: 'user_dek' });

export class UserKeyring {
  private readonly cache = new Map<string, { key: UserKey; expires: number }>();
  private readonly inflight = new Map<string, Promise<UserKey>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(private readonly opts: KeyringOptions) {
    this.ttlMs = opts.ttlMs ?? 5 * 60_000;
    this.maxEntries = opts.maxEntries ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  /** The user's key. Throws KeyUnavailableError when none exists. */
  async get(userId: string): Promise<UserKey> {
    const hit = this.cache.get(userId);
    if (hit && hit.expires > this.now()) return hit.key;
    if (hit) this.evict(userId);
    const pending = this.inflight.get(userId);
    if (pending) return pending;
    const load = this.load(userId).finally(() => this.inflight.delete(userId));
    this.inflight.set(userId, load);
    return load;
  }

  /** Creates the user's DEK if missing (signup), then returns it. */
  async provision(userId: string): Promise<UserKey> {
    const existing = await this.opts.store.load(userId);
    if (existing) return this.get(userId);
    const dk = await this.opts.kms.generateDataKey(this.opts.wrappingKeyId, dekContext(userId));
    // A concurrent provision may win; then the other key is stored and get() loads it.
    await this.opts.store.saveIfAbsent(userId, {
      wrappedDek: dk.wrapped as WrappedKey,
      dekVersion: 1,
    });
    dk.plaintext.fill(0);
    return this.get(userId);
  }

  /**
   * Re-wraps the DEK under `newWrappingKeyId` (or the current key after a KMS
   * key change). The DEK itself and every ciphertext stay valid.
   */
  async rewrap(userId: string, newWrappingKeyId: string): Promise<void> {
    const stored = await this.opts.store.load(userId);
    if (!stored) throw new KeyUnavailableError(userId);
    const dek = await this.opts.kms.decrypt(
      this.opts.wrappingKeyId,
      stored.wrappedDek,
      dekContext(userId),
    );
    const wrapped = await this.opts.kms.encrypt(newWrappingKeyId, dek, dekContext(userId));
    dek.fill(0);
    await this.opts.store.replace(userId, {
      wrappedDek: wrapped as WrappedKey,
      dekVersion: stored.dekVersion,
    });
    this.evict(userId);
  }

  /** Crypto-shred: destroy the wrapped DEK and zero every cached copy in this process. */
  async shred(userId: string): Promise<void> {
    await this.opts.store.destroy(userId);
    this.evict(userId, { zero: true });
  }

  /**
   * Drop the cached key. Plain eviction (TTL, capacity) leaves the material
   * intact for requests still holding it; `zero` (shred, or a shred event
   * from another process) destroys it immediately.
   */
  evict(userId: string, options: { zero?: boolean } = {}): void {
    const hit = this.cache.get(userId);
    if (hit && options.zero === true) hit.key.destroy();
    this.cache.delete(userId);
  }

  private async load(userId: string): Promise<UserKey> {
    const stored = await this.opts.store.load(userId);
    if (!stored) throw new KeyUnavailableError(userId);
    const dek = await this.opts.kms.decrypt(
      this.opts.wrappingKeyId,
      stored.wrappedDek,
      dekContext(userId),
    );
    const key = new UserKey(userId, stored.dekVersion, dek);
    dek.fill(0);
    if (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.evict(oldest);
    }
    this.cache.set(userId, { key, expires: this.now() + this.ttlMs });
    return key;
  }
}
