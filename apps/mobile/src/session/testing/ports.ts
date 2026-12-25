/**
 * Test doubles for the session ports (T-910 part 2). Plain TypeScript on Web Crypto, so jest-expo
 * and Vitest (test 4, against the real API) use the same ones. Not for production.
 */
import type { DevicePublicJwk } from '@autopilot/contracts';
import type {
  Browser,
  BrowserResult,
  Clock,
  Crypto,
  DeviceKey,
  FirstRun,
  SessionPorts,
  Vault,
  VaultState,
} from '../ports';

export interface MemoryVault extends Vault {
  /** Every value ever written, in order: what a scan for tokens must look through. */
  readonly writes: VaultState[];
  peek(): VaultState | null;
  /** Make the next write throw, as a crash at that effect boundary would. */
  failNextWrite(): void;
}

export function memoryVault(initial: VaultState | null = null): MemoryVault {
  let held = initial;
  let fail = false;
  const writes: VaultState[] = [];
  return {
    writes,
    peek: () => held,
    failNextWrite: () => {
      fail = true;
    },
    exists: () => Promise.resolve(held !== null),
    read: () => Promise.resolve(held),
    write(state) {
      if (fail) {
        fail = false;
        return Promise.reject(new Error('crash'));
      }
      held = state;
      writes.push(state);
      return Promise.resolve();
    },
    clear() {
      held = null;
      return Promise.resolve();
    },
  };
}

export interface TestDeviceKey extends DeviceKey {
  /** The live key's public half, or null once deleted. */
  publicJwk(): DevicePublicJwk | null;
}

/** A software P-256 key standing in for the Secure Enclave or StrongBox one. */
export function webCryptoDeviceKey(): TestDeviceKey {
  let pair: CryptoKeyPair | null = null;
  let jwk: DevicePublicJwk | null = null;
  return {
    publicJwk: () => jwk,
    async create() {
      pair = await globalThis.crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
      );
      const pub = await globalThis.crypto.subtle.exportKey('jwk', pair.publicKey);
      jwk = { kty: 'EC', crv: 'P-256', x: pub.x ?? '', y: pub.y ?? '' };
      return jwk;
    },
    async sign(data) {
      if (pair === null) throw new Error('no device key');
      const sig = await globalThis.crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.privateKey,
        Uint8Array.from(data),
      );
      return new Uint8Array(sig);
    },
    delete() {
      pair = null;
      jwk = null;
      return Promise.resolve();
    },
  };
}

export const webCrypto: Crypto = {
  randomBytes: (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
  sha256: async (data) =>
    new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', Uint8Array.from(data))),
};

export interface FakeClock extends Clock {
  advance(ms: number): void;
  /** Fires every pending timeout, as if each deadline had passed. */
  fireTimeouts(): void;
  /** Every timeout asked for, in ms. */
  readonly timeouts: number[];
  /** Every sleep asked for, in order. */
  readonly sleeps: number[];
}

/** Time moves only when told to; a sleep returns at once and moves the clock by its length. */
export function fakeClock(start = Date.UTC(2026, 11, 24, 12)): FakeClock {
  let t = start;
  const sleeps: number[] = [];
  const pending = new Set<() => void>();
  const timeouts: number[] = [];
  return {
    sleeps,
    timeouts,
    timeout(ms, fire) {
      timeouts.push(ms);
      pending.add(fire);
      return () => pending.delete(fire);
    },
    fireTimeouts() {
      const due = [...pending];
      pending.clear();
      for (const fire of due) fire();
    },
    now: () => t,
    advance(ms) {
      t += ms;
    },
    sleep(ms) {
      sleeps.push(ms);
      t += ms;
      return Promise.resolve();
    },
  };
}

export function memoryFirstRun(marked = true): FirstRun & { marked(): boolean } {
  let m = marked;
  return {
    marked: () => m,
    isMarked: () => Promise.resolve(m),
    mark() {
      m = true;
      return Promise.resolve();
    },
  };
}

export interface ScriptedBrowser extends Browser {
  readonly opened: { url: string; returnUrl: string }[];
}

/** Hands the opened URL to `answer`, which plays the web pages and returns what the browser would. */
export function scriptedBrowser(
  answer: (url: string, returnUrl: string) => BrowserResult | Promise<BrowserResult>,
): ScriptedBrowser {
  const opened: { url: string; returnUrl: string }[] = [];
  return {
    opened,
    openAuthSession(url, returnUrl) {
      opened.push({ url, returnUrl });
      return Promise.resolve(answer(url, returnUrl));
    },
  };
}

export interface TestPorts extends SessionPorts {
  readonly vault: MemoryVault;
  readonly deviceKey: TestDeviceKey;
  readonly clock: FakeClock;
  readonly browser: ScriptedBrowser;
  readonly firstRun: FirstRun & { marked(): boolean };
  /** What the session logged: reason codes only. */
  readonly logged: string[];
  wipes(): number;
}

export function testPorts(input: {
  readonly fetch: typeof fetch;
  readonly browser: ScriptedBrowser;
  readonly vault?: MemoryVault;
  readonly firstRun?: FirstRun & { marked(): boolean };
}): TestPorts {
  const logged: string[] = [];
  let wipes = 0;
  return {
    vault: input.vault ?? memoryVault(),
    deviceKey: webCryptoDeviceKey(),
    browser: input.browser,
    crypto: webCrypto,
    firstRun: input.firstRun ?? memoryFirstRun(),
    clock: fakeClock(),
    fetch: input.fetch,
    logged,
    log: (event, detail) => logged.push(detail === undefined ? event : `${event} ${detail}`),
    onWipe: () => {
      wipes += 1;
    },
    wipes: () => wipes,
  };
}
