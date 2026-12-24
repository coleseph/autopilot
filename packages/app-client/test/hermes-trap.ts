// Makes the Node and DOM globals that Hermes (React Native) does not provide throw while code of
// this package reads them (T-904 section 5.4), so a view model that reaches for one fails under
// Vitest the same way it would on the phone. A global is trapped only for reads that come from
// this package's own source; Vitest and Node internals (which read `setImmediate` and `Buffer` to
// report results) get the real value. Restored after each test.
import { afterEach, beforeEach } from 'vitest';

export const TRAPPED = [
  'Buffer',
  'setImmediate',
  'window',
  'document',
  'navigator',
  'localStorage',
] as const;

/** Frames of this package's source and tests, not of this setup file. */
const OWN = /[\\/]packages[\\/]app-client[\\/](?:src)[\\/]/u;

/** True when the code that read the global is this package's own, not Node or Vitest internals. */
function calledFromOwnSource(): boolean {
  const frames = (new Error().stack ?? '').split('\n').slice(1);
  const caller = frames.find((f) => !f.includes('hermes-trap'));
  return caller !== undefined && OWN.test(caller);
}

const saved = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  for (const name of TRAPPED) {
    const was = Object.getOwnPropertyDescriptor(globalThis, name);
    saved.set(name, was);
    // Vitest swaps some of these (setImmediate) while it reports a result, so writes go through.
    let current: unknown = was?.get ? was.get.call(globalThis) : was?.value;
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get() {
        if (calledFromOwnSource()) throw new Error(`${name} is not available on Hermes`);
        return current;
      },
      set(value: unknown) {
        current = value;
      },
    });
  }
});

afterEach(() => {
  for (const name of TRAPPED) {
    const was = saved.get(name);
    if (was) Object.defineProperty(globalThis, name, was);
    else Reflect.deleteProperty(globalThis, name);
  }
  saved.clear();
});
