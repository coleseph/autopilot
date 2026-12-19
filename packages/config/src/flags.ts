import { createHash } from 'node:crypto';

export type FlagValue = boolean;

export interface FlagDefinition {
  key: string;
  defaultValue: FlagValue;
  /** Percentage (0-100) of users who get `true` when no override exists. */
  rolloutPercent?: number;
}

/** Backed by feature_flags and feature_flag_overrides (user-scoped, RLS). */
export interface FlagStore {
  getDefinition(key: string): Promise<FlagDefinition | undefined>;
  getOverride(userId: string, key: string): Promise<FlagValue | undefined>;
}

/** Stable bucket 0-99 for a user and flag, so rollouts are sticky and independent per flag. */
export function rolloutBucket(userId: string, key: string): number {
  const digest = createHash('sha256').update(`${key}:${userId}`).digest();
  return digest.readUInt32BE(0) % 100;
}

export interface FlagEvaluator {
  isEnabled(key: string, userId: string): Promise<boolean>;
}

/** Order: per-user override, then percentage rollout, then default. Unknown flags are off. */
export function createFlagEvaluator(store: FlagStore): FlagEvaluator {
  return {
    async isEnabled(key, userId) {
      const def = await store.getDefinition(key);
      if (!def) return false;
      const override = await store.getOverride(userId, key);
      if (override !== undefined) return override;
      if (def.rolloutPercent !== undefined) return rolloutBucket(userId, key) < def.rolloutPercent;
      return def.defaultValue;
    },
  };
}

export function createInMemoryFlagStore(
  defs: FlagDefinition[],
  overrides: Record<string, FlagValue> = {},
): FlagStore {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  return {
    getDefinition: (key) => Promise.resolve(byKey.get(key)),
    getOverride: (userId, key) => Promise.resolve(overrides[`${userId}:${key}`]),
  };
}
