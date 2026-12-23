/**
 * One per-user budget for showing S3 answers (T-732 condition 2): `selfId.get` and
 * `applications.copySheetField` draw from the same counter, so together they cannot exceed
 * REVEALS_PER_HOUR. The counter lives in the shared store (ADR-0027) and fails closed: a store
 * failure propagates as `KvUnavailableError` (503) and nothing is decrypted.
 */
import { AppError } from '@autopilot/contracts';
import type { KvStore } from '@autopilot/kv';

export const REVEALS_PER_HOUR = 30;
const WINDOW_MS = 60 * 60 * 1000;

export interface RevealBudget {
  /** Counts one reveal for `userId`; throws `rate_limited` (429) past the hourly cap. */
  take(userId: string): Promise<void>;
}

export function createRevealBudget(kv: KvStore): RevealBudget {
  return {
    async take(userId) {
      // A lockout counter, not a soft limit: refused reveals still count, so retrying does not help.
      const { count } = await kv.hit(`reveal:s3:${userId}`, WINDOW_MS);
      if (count > REVEALS_PER_HOUR) {
        throw new AppError('rate_limited', 'Too many sensitive answers shown; try again later', [
          { path: 'reveal', code: 'hourly_limit' },
        ]);
      }
    },
  };
}
