/** Wiring record for the auth module (T-103 section 2). Built once at startup, or by tests. */
import type { DevicePublicJwk, DeviceSummary, MobilePlatform } from '@autopilot/contracts';
import type { AccountStatus } from '@autopilot/db';
import type { DeviceStore } from './devices.js';
import type { ExtensionVersionGate } from './extension-version.js';
import type { MobileVersionGate } from './mobile-version.js';
import type { TokenSigner, TokenVerifierKeys } from './jwt.js';
import type { FloorGate } from './not-before.js';
import type { KvStore } from '@autopilot/kv';
import type { AuditSink, AuthProvider, Clock } from './types.js';

export interface AuthSecrets {
  /** Signs step-up grant cookies. */
  readonly grantKey: string;
  /** Binds CSRF tokens to a session id. */
  readonly csrfKey: string;
  /** Signs the context cookie and the sign-in state cookie. */
  readonly contextKey: string;
  /** HMAC pepper for refresh-token hashes (flag H). */
  readonly refreshPepper: string;
  /**
   * HKDF subkeys of the counter key (T-510 CO-25, ./subkeys.ts). `lockout` keys the per-subject counters, so
   * raw emails and ids never sit in the store; `device` keys `known_devices.device_hash`.
   */
  readonly lockoutKey: Uint8Array;
  readonly deviceKey: Uint8Array;
  /** Keys `invites.code_hash` (T-991): a database read gives out no usable code. */
  readonly inviteKey: Uint8Array;
}

/** Sign-up is by invitation and no live code came with this one (T-991). */
export class InviteRequired extends Error {
  constructor() {
    super('invite required');
    this.name = 'InviteRequired';
  }
}

export interface IdentityStore {
  /** Our user id for a provider user, or null. */
  findUserId(providerUserId: string): Promise<string | null>;
  /**
   * Creates the users row (our own UUID) when none exists. This is the one place an account is
   * made, so the invitation gate lives here (T-991): while sign-up is closed it spends
   * `inviteHash` in the same transaction, and throws `InviteRequired`, leaving no row, without a
   * live one.
   */
  createUser(input: {
    providerUserId: string;
    email: string;
    inviteHash?: Uint8Array | undefined;
  }): Promise<string>;
  setLinkPending(userId: string, pending: boolean): Promise<void>;
  /**
   * The account's status, read once per authenticated request in the principal step (T-810).
   * Null when the user row is gone or marked deleted.
   */
  accountStatus(userId: string): Promise<AccountStatus | null>;
  /** The provider user id of our user, or null when the row is gone (T-906: phone session routes). */
  providerUserIdOf(userId: string): Promise<string | null>;
}

export type RotateOutcome =
  | {
      readonly kind: 'ok';
      readonly userId: string;
      readonly pairingId: string;
      readonly familyId: string;
      /** A T-910 late retry: ms since the presented token was first used. */
      readonly lateRetryGapMs?: number;
    }
  | { readonly kind: 'reuse'; readonly userId: string; readonly pairingId: string }
  | { readonly kind: 'invalid' };

/** Which client a pairing belongs to (T-901). Both live in extension_pairings. */
export type PairingAudience = 'extension' | 'mobile';

/** A phone's hardware key (T-901 T2b): its public JWK and RFC 7638 thumbprint. */
export interface DeviceKey {
  readonly jwk: DevicePublicJwk;
  readonly thumbprint: string;
}

export interface PairingStore {
  create(input: {
    /** Defaults to 'extension'. */
    audience?: PairingAudience;
    /** Required for, and only for, a mobile pairing. */
    deviceKey?: DeviceKey;
    platform?: MobilePlatform | undefined;
    userId: string;
    deviceLabel: string;
    /** From the extension (T-726). Revokes the same user's older pairing of this install, atomically. */
    installationId?: string | undefined;
    tokenHash: Uint8Array;
    /** Chosen by the caller, which signs the first access token before the pairing is written (T-890). */
    ids?: { readonly pairingId: string; readonly familyId: string };
  }): Promise<{ pairingId: string; familyId: string; replaced: readonly string[] }>;
  rotate(input: {
    /** The endpoint's audience: a token of another audience is invalid there. Defaults to 'extension'. */
    audience?: PairingAudience;
    userId: string;
    presentedHash: Uint8Array;
    nextHash: Uint8Array;
    /** Bulk revocation floor: a pairing created before it cannot refresh (T-510 CO-8). */
    notBefore?: Date | null;
    /** T-910 section 5.3: device-bound tokens only, after the proof passed. */
    lateRetry?: { readonly windowMs: number; readonly maxPerWindow: number };
  }): Promise<RotateOutcome>;
  /**
   * The pairing and family a refresh token belongs to, or null. Reads only, and says nothing about
   * whether the token is still good: `rotate` decides that (T-890).
   */
  refreshRef(input: {
    audience: PairingAudience;
    userId: string;
    presentedHash: Uint8Array;
  }): Promise<{ readonly pairingId: string; readonly familyId: string } | null>;
  /**
   * The device key a mobile refresh token is bound to, or null. Reads only: no lock, no write, so
   * a request whose proof fails leaves the token as it was (T-901 T2b).
   */
  deviceKey(input: {
    userId: string;
    presentedHash: Uint8Array;
  }): Promise<(DeviceKey & { readonly pairingId: string }) | null>;
  list(userId: string): Promise<DeviceSummary[]>;
  /**
   * The owner check for a device route, inside the route's own user transaction (`tx`): opens no
   * other, since user transactions do not nest (T-728).
   */
  ownsInTx(tx: object, userId: string, pairingId: string): Promise<boolean>;
  /** The revoked pairing's audience, so it is denied and audited as its own kind; null if none. */
  revoke(userId: string, pairingId: string): Promise<PairingAudience | null>;
  isActive(userId: string, pairingId: string): Promise<boolean>;
}

export interface AuthServices {
  readonly provider: AuthProvider;
  readonly kv: KvStore;
  readonly audit: AuditSink;
  readonly identities: IdentityStore;
  readonly pairings: PairingStore;
  /** Known browsers and the new-device sign-in notice (T-510 CO-21). */
  readonly devices: DeviceStore;
  readonly secrets: AuthSecrets;
  readonly signer: TokenSigner;
  readonly verifierKeys: TokenVerifierKeys;
  /** `iss` of extension access tokens, and the API's public origin; mobile tokens use `<issuer>/mobile`. */
  readonly issuer: string;
  /** Exact claimed-HTTPS app links a mobile pairing may return to (T-901 T7). Empty: mobile pairing is off. */
  readonly mobileRedirectUris?: readonly string[];
  /** Where the provider sends the browser back: the web app's /auth/callback, which calls the API. */
  readonly redirectUri: string;
  readonly now: Clock;
  /** Bulk revocation floors (T-510 CO-8 part 3). Left out (tests, dev): no floors. */
  readonly floors?: FloorGate;
  /** Minimum extension version (T-510 CO-8). Absent means no minimum is enforced. */
  readonly extensionVersion?: ExtensionVersionGate;
  /** Minimum phone-app version per platform (T-914). Absent means no minimum is enforced. */
  readonly mobileVersion?: MobileVersionGate;
  /** CO-24 (AB-06): fingerprints the verified sign-in email. Absent (tests, dev): no signal. */
  readonly emailReuse?: { account(userId: string, email: string): Promise<void> };
}

export const EXTENSION_AUDIENCE = 'autopilot-extension';
/** `aud` of mobile access tokens (T-901 T1). */
export const MOBILE_AUDIENCE = 'autopilot-mobile';
/** `aud` of mobile step-up grants (T-901 section 2.1): never accepted as an access token. */
export const MOBILE_STEP_UP_AUDIENCE = 'autopilot-mobile-step-up';
