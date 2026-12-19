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

/** A guard answers whether a flag's operational preconditions hold right now. */
export type FlagGuard = () => Promise<boolean>;

/**
 * Wraps an evaluator so that a guarded key is on only when its guard says so. A guard that is
 * false or throws turns the flag off for everyone, whatever the store says (T-602 AC 5).
 */
export function withFlagGuards(
  inner: FlagEvaluator,
  guards: Readonly<Record<string, FlagGuard>>,
): FlagEvaluator {
  return {
    async isEnabled(key, userId) {
      const guard = guards[key];
      if (guard !== undefined) {
        let allowed: boolean;
        try {
          allowed = await guard();
        } catch {
          allowed = false;
        }
        if (!allowed) return false;
      }
      return inner.isEnabled(key, userId);
    },
  };
}

export interface CheckReading {
  readonly ok: boolean;
  readonly checkedAt: Date;
}

/** A guard that needs every named check to be ok and newer than its maximum age. */
export function freshChecksGuard(
  read: (name: string) => Promise<CheckReading | null>,
  required: Readonly<Record<string, number>>,
  now: () => Date = () => new Date(),
): FlagGuard {
  return async () => {
    for (const [name, maxAgeMs] of Object.entries(required)) {
      const c = await read(name);
      if (c === null || !c.ok || now().getTime() - c.checkedAt.getTime() > maxAgeMs) return false;
    }
    return true;
  };
}

const HOUR_MS = 3_600_000;
/** The voice_practice preconditions (design section 4): opt-out verified within 36 h, sweeper ran within 1 h. */
export const VOICE_PRACTICE_CHECKS = {
  aws_ai_opt_out: 36 * HOUR_MS,
  audio_sweep: HOUR_MS,
} as const;
