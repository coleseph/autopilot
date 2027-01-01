/**
 * How many people had model spend in the last seven days (T-980 D5), for the route limits. Each
 * process reads it at most every five minutes. When a read fails the last number is kept for an
 * hour and after that it is 0, which gives each route its base: a fault makes a limit smaller, never
 * larger.
 */
import { llmActiveUsers, type DataAccess } from '@autopilot/db';

export interface ActiveUsersPort {
  current(): Promise<number>;
}

export const ACTIVE_USERS_REFRESH_MS = 5 * 60_000;
export const ACTIVE_USERS_STALE_MS = 60 * 60_000;

export function createActiveUsers(
  read: () => Promise<number>,
  now: () => number = Date.now,
): ActiveUsersPort {
  let value = 0;
  let readAt: number | null = null;
  let inFlight: Promise<void> | null = null;
  const refresh = (): Promise<void> => {
    inFlight ??= read()
      .then((n) => {
        value = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
        readAt = now();
      })
      .catch(() => {
        // Keep the last number until it is an hour old; `current` drops it then.
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };
  return {
    async current() {
      const t = now();
      if (readAt === null || t - readAt >= ACTIVE_USERS_REFRESH_MS) await refresh();
      if (readAt === null || now() - readAt >= ACTIVE_USERS_STALE_MS) return 0;
      return value;
    },
  };
}

export function createDbActiveUsers(data: DataAccess): ActiveUsersPort {
  return createActiveUsers(() => data.withGlobalReadTx((tx) => llmActiveUsers(tx)));
}
