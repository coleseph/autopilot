/**
 * Remembers that the API refused this build as too old (426, CO-8) so the side panel can say so
 * without making a call of its own. A non-secret boolean in `storage.session`: it clears when the
 * browser restarts or the extension updates, and on the next call that succeeds. Tokens and the
 * pairing are never touched: updating the extension is the whole fix.
 */
import { ExtensionOutdatedError, type AuthedApi } from './api.js';
import type { StorageArea } from './chrome.js';

export const OUTDATED_KEY = 'versionTooOld';

export interface OutdatedFlag {
  isOutdated(): Promise<boolean>;
  mark(): Promise<void>;
  clear(): Promise<void>;
}

export function createOutdatedFlag(session: StorageArea): OutdatedFlag {
  return {
    async isOutdated() {
      return (await session.get(OUTDATED_KEY))[OUTDATED_KEY] === true;
    },
    async mark() {
      await session.set({ [OUTDATED_KEY]: true });
    },
    async clear() {
      await session.remove(OUTDATED_KEY);
    },
  };
}

/** Wraps an API so a 426 sets the flag and any later success clears it. Errors pass through unchanged. */
export function trackOutdated(api: AuthedApi, flag: OutdatedFlag): AuthedApi {
  return {
    async call(contract, ...args) {
      try {
        const res = await api.call(contract, ...args);
        if (await flag.isOutdated()) await flag.clear();
        return res;
      } catch (err) {
        if (err instanceof ExtensionOutdatedError) await flag.mark().catch(() => undefined);
        throw err;
      }
    },
  };
}
