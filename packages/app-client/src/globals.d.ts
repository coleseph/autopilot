// The runtime globals that Hermes (React Native) and Node both provide, and nothing else. The
// package may use these as types; calling `fetch` directly is still refused by the lint rule in
// eslint.config.mjs (requests go through the Transport). Contracts' client-runtime.ts needs them
// to type-check. T-904 design section 5.2.

/** React Native networking: fetch, Headers, Request, Response (reactnative.dev/docs/network). */
declare function fetch(input: string | URL, init?: RequestInit): Promise<Response>;
declare class Headers {
  constructor(init?: Record<string, string> | Headers | [string, string][]);
  get(name: string): string | null;
  has(name: string): boolean;
  set(name: string, value: string): void;
  append(name: string, value: string): void;
  forEach(cb: (value: string, key: string) => void): void;
}
interface RequestInit {
  method?: string;
  headers?: Record<string, string> | Headers;
  body?: string | Uint8Array | null;
  signal?: AbortSignal | null;
}
declare class Request {
  constructor(input: string | URL, init?: RequestInit);
  readonly url: string;
}
interface Response {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: Headers;
  json(): Promise<unknown>;
  text(): Promise<string>;
}
declare const Response: {
  new (
    body?: string | null,
    init?: { status?: number; headers?: Record<string, string> },
  ): Response;
};
/** React Native documents URL and URLSearchParams (via a polyfill, expo SDK 50+). */
declare class URL {
  constructor(input: string, base?: string | URL);
  readonly href: string;
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly port: string;
  readonly hostname: string;
  readonly host: string;
  readonly pathname: string;
  readonly search: string;
}
declare class URLSearchParams {
  constructor(init?: string | Record<string, string>);
  append(name: string, value: string): void;
  toString(): string;
}
/** Hermes provides AbortController (RN 0.60+). */
declare class AbortSignal {
  readonly aborted: boolean;
}
declare class AbortController {
  readonly signal: AbortSignal;
  abort(): void;
}
/** Hermes provides TextEncoder and TextDecoder (RN 0.74+). */
declare class TextEncoder {
  encode(input?: string): Uint8Array;
}
declare class TextDecoder {
  decode(input?: Uint8Array): string;
}
/** Timers and console are part of the React Native runtime. */
declare function setTimeout(cb: () => void, ms?: number): unknown;
declare function clearTimeout(id: unknown): void;
declare const console: {
  log(...a: unknown[]): void;
  warn(...a: unknown[]): void;
  error(...a: unknown[]): void;
};
