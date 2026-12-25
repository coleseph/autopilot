/**
 * Everything the session needs from the phone (T-910 design section 2). The core is plain
 * TypeScript behind these ports, so the same code runs under jest-expo and, under Vitest, against
 * the real API auth module. Part 3 supplies the native adapters (T-911's secure store and device
 * key, expo-web-browser, expo-crypto, expo-file-system).
 */
import type { DevicePublicJwk } from '@autopilot/contracts';

/** What the vault holds: secrets only (T-911 R2), plus the marker for a refresh in flight. */
export interface VaultState {
  readonly refreshToken: string;
  readonly pairingId: string;
  /** Sent with every pairing so a re-pair from this install replaces the old one (T-726). */
  readonly installationId: string;
  /** Write-ahead marker (section 5.2): set before a refresh is sent, cleared after the new token is stored. */
  readonly rotationStartedAt?: number;
}

/** The Keychain or Keystore, through T-911's typed wrapper. */
export interface Vault {
  /** True when anything is stored, without reading a secret (the reinstall check). */
  exists(): Promise<boolean>;
  read(): Promise<VaultState | null>;
  write(state: VaultState): Promise<void>;
  clear(): Promise<void>;
}

/** The non-exportable P-256 key (T-901 T2b, T-911 R3). No key material crosses this port. */
export interface DeviceKey {
  /** Makes a new key, replacing any old one, and returns its public half. */
  create(): Promise<DevicePublicJwk>;
  /** An ES256 signature over `data`: 64 bytes, r then s (IEEE P1363). */
  sign(data: Uint8Array): Promise<Uint8Array>;
  delete(): Promise<void>;
}

export type BrowserResult =
  { readonly type: 'success'; readonly url: string } | { readonly type: 'cancel' };

/** The system browser auth session: ASWebAuthenticationSession on iOS, Custom Tabs on Android. */
export interface Browser {
  /**
   * `ephemeral` keeps the session's cookies out of Safari's (iOS `preferEphemeralSession`); Gmail
   * connect uses it so a flow cookie never outlives its flow (T-926). Custom Tabs have no such switch.
   */
  openAuthSession(
    url: string,
    returnUrl: string,
    options?: { readonly ephemeral?: boolean },
  ): Promise<BrowserResult>;
}

export interface Crypto {
  /** n bytes from the platform's secure random source. */
  randomBytes(n: number): Uint8Array;
  sha256(data: Uint8Array): Promise<Uint8Array>;
}

/**
 * A marker file in the app's own container, deleted on uninstall while the Keychain is not
 * (section 7). On iOS it is excluded from backups, so a restore cannot bring it back.
 */
export interface FirstRun {
  isMarked(): Promise<boolean>;
  mark(): Promise<void>;
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Calls `fire` after `ms` unless the returned cancel runs first (setTimeout on the phone). */
  timeout(ms: number, fire: () => void): () => void;
}

export interface SessionPorts {
  readonly vault: Vault;
  readonly deviceKey: DeviceKey;
  readonly browser: Browser;
  readonly crypto: Crypto;
  readonly firstRun: FirstRun;
  readonly clock: Clock;
  readonly fetch: typeof fetch;
  /** Reason codes only; never a token, URL fragment or body (section 8). */
  readonly log?: (event: string, detail?: string) => void;
  /** Clears server data held in memory (the app-client query cache) on sign-out and wipe. */
  readonly onWipe?: () => void;
  /** The API answered 426: this build is below the minimum, so the app shows the update page (T-914). */
  readonly onUpdateRequired?: () => void;
}

export interface SessionConfig {
  readonly apiOrigin: string;
  /** The web origin that serves /m/pair and the claimed return link (T-902). */
  readonly webOrigin: string;
  /** The name the pairing page suggests for this phone. */
  readonly deviceLabel: string;
  /** What this phone runs; sent once at pairing so the device list can say so (T-931). */
  readonly platform?: 'ios' | 'android';
  /** This build's store version, sent on every call so the server can refuse an old build (T-914). */
  readonly appVersion?: string;
  /** Validate API responses with the contracts' schemas (dev and staging builds). */
  readonly validateResponses?: boolean;
}

/**
 * The config with each origin reduced to `new URL(x).origin`, so a trailing slash or an upper-case
 * host cannot make the transport's same-origin check refuse our own API, or the proof's `htu`
 * differ from the URL the API sees. Anything that is not an http(s) origin throws.
 */
export function normaliseSessionConfig(config: SessionConfig): SessionConfig {
  return {
    ...config,
    apiOrigin: originOnly(config.apiOrigin, 'apiOrigin'),
    webOrigin: originOnly(config.webOrigin, 'webOrigin'),
  };
}

function originOnly(raw: string, what: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new TypeError(`${what} is not a URL`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    throw new TypeError(`${what} must be http(s)`);
  if (
    u.username !== '' ||
    u.password !== '' ||
    (u.pathname !== '/' && u.pathname !== '') ||
    u.search !== '' ||
    u.hash !== ''
  )
    throw new TypeError(`${what} must be an origin only`);
  return u.origin;
}

/** The exact claimed link the browser hands back to the app; it must be on MOBILE_REDIRECT_URIS. */
export const returnUrlOf = (config: SessionConfig): string => `${config.webOrigin}/m/callback`;
