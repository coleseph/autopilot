/**
 * Test doubles for the consent port (T-924). Imported only by tests: the boundaries rule
 * `ai-consent-test-double-only-in-tests` fails any other importer, so production code cannot
 * satisfy the required `consent` dependency with an allow-all.
 */
import type { ConsentPort } from './consent.js';

/** Every user has granted. */
export function allowAllConsent(): ConsentPort {
  return { isGranted: () => Promise.resolve(true) };
}

/** Nobody has granted. */
export function denyAllConsent(): ConsentPort {
  return { isGranted: () => Promise.resolve(false) };
}

export interface MemoryConsent extends ConsentPort {
  grant(userId: string): void;
  withdraw(userId: string): void;
  /** How many times the port was read, for "checked on every call" tests. */
  readonly reads: number;
}

/** An in-memory answer per user, granted only after `grant`. */
export function createMemoryConsent(granted: readonly string[] = []): MemoryConsent {
  const set = new Set(granted);
  let reads = 0;
  return {
    isGranted: (userId) => {
      reads += 1;
      return Promise.resolve(set.has(userId));
    },
    grant: (userId) => void set.add(userId),
    withdraw: (userId) => void set.delete(userId),
    get reads() {
      return reads;
    },
  };
}
