import { useSyncExternalStore } from 'react';

/**
 * The server refused this build with a 426 (T-914). Once set it stays set until the app is
 * restarted: the only way out is a newer build from the store, so nothing resets it.
 */
let required = false;
const listeners = new Set<() => void>();

export function markUpdateRequired(): void {
  if (required) return;
  required = true;
  for (const l of listeners) l();
}

export function useUpdateRequired(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    () => required,
    () => false,
  );
}

/** Tests only: a fresh start. */
export function resetUpdateRequiredForTests(): void {
  required = false;
  for (const l of listeners) l();
}
