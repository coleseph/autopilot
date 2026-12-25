/**
 * Egress guard for jest-expo tests (T-908 section 3, layer L1). React Native's networking is JS in
 * jest, so replacing `fetch`, `XMLHttpRequest` and `WebSocket` covers it: a request to anything
 * but loopback throws and is recorded, and the shared `afterEach` (egress-setup.ts) fails the test
 * that made it, even when the code under test swallowed the error.
 */

export interface EgressTarget {
  fetch?: unknown;
  XMLHttpRequest?: unknown;
  WebSocket?: unknown;
}

export interface EgressGuard {
  /** Hosts refused since the last `take`. */
  take(): string[];
  restore(): void;
}

/** 127.0.0.0/8, ::1 and `localhost`; the Android emulator's 10.0.2.2 is the e2e variant's rule, not jest's. */
export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/** The host of an absolute URL, or `null` for a relative one (which has no network destination). */
export function hostOf(input: unknown): string | null {
  const text =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : typeof input === 'object' && input !== null && 'url' in input
          ? String(input.url)
          : String(input);
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
  try {
    return new URL(text).hostname;
  } catch {
    return text;
  }
}

export function installEgressGuard(target: EgressTarget): EgressGuard {
  const refused: string[] = [];
  const original = { ...target };
  const check = (input: unknown): void => {
    const host = hostOf(input);
    if (host === null || isLoopbackHost(host)) return;
    refused.push(host);
    throw new TypeError(`[egress-guard] refused ${host}: tests may reach loopback only`);
  };

  if (typeof target.fetch === 'function') {
    const inner = target.fetch as (input: unknown, init?: unknown) => Promise<unknown>;
    target.fetch = (input: unknown, init?: unknown) => {
      try {
        check(input);
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
      return inner(input, init);
    };
  }
  if (typeof target.XMLHttpRequest === 'function') {
    const Inner = target.XMLHttpRequest as new () => { open(method: string, url: string): void };
    target.XMLHttpRequest = class extends Inner {
      override open(method: string, url: string, ...rest: unknown[]): void {
        check(url);
        (super.open as (...a: unknown[]) => void)(method, url, ...rest);
      }
    };
  }
  if (typeof target.WebSocket === 'function') {
    const Inner = target.WebSocket as new (url: string, ...rest: unknown[]) => object;
    target.WebSocket = class extends Inner {
      constructor(url: string, ...rest: unknown[]) {
        check(url);
        super(url, ...rest);
      }
    };
  }

  return {
    take() {
      return refused.splice(0, refused.length);
    },
    restore() {
      Object.assign(target, original);
    },
  };
}
