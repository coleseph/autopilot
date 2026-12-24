/**
 * The database consent port (T-924 D5). One indexed read of the user's own row per call, with no
 * cache, so a withdrawal stops the very next call. When the caller already holds a user transaction
 * for the same user the read uses it (design section 11, condition 3), so a worker never holds two
 * connections for one call; otherwise it opens its own short read transaction.
 */
import { aiConsentAllows, currentUserTx, readAiConsent, type DataAccess } from '@autopilot/db';
import type { ConsentPort } from './consent.js';

export interface DbConsentOptions {
  /** The current disclosure version (AI_CONSENT_VERSION in packages/contracts). */
  readonly version: number;
}

export function createDbConsent(data: DataAccess, options: DbConsentOptions): ConsentPort {
  if (!Number.isInteger(options.version) || options.version < 1)
    throw new RangeError('the consent version must be a positive integer');
  return {
    async isGranted(userId) {
      const open = currentUserTx(userId);
      const record =
        open === undefined
          ? await data.withUserTx(userId, (tx) => readAiConsent(tx, userId))
          : await readAiConsent(open, userId);
      return aiConsentAllows(record, options.version);
    },
  };
}
