/** Ports the auth module depends on (T-103 section 2). Everything here uses our own types, never SDK types. */
import type { AuthMethod } from '@autopilot/contracts';

export interface ProviderUser {
  /** The provider's user id (WorkOS). Never leaves apps/api/src/auth and the users row. */
  readonly id: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

export interface ProviderSession {
  readonly sid: string;
  readonly providerUserId: string;
  /** Seconds since epoch of the last active sign-in; refresh never moves it. */
  readonly authTime: number;
  readonly authMethod: AuthMethod;
  readonly createdAt: number;
  readonly lastActiveAt: number;
  readonly ip: string;
  readonly userAgent: string;
}

export interface SignInResult {
  readonly user: ProviderUser;
  readonly session: ProviderSession;
  /** Sealed session cookie value to store in __Host-ap_session. */
  readonly sealedSession: string;
  /** Set when the provider linked a Google identity to an existing user (TM-AUT-02). */
  readonly linkedIdentity?: {
    readonly provider: 'google';
    readonly sub: string;
    readonly emailVerified: boolean;
  };
}

export interface LoadedSession {
  readonly user: ProviderUser;
  readonly session: ProviderSession;
  /** Present when the access token was refreshed and the cookie must be rewritten. */
  readonly refreshedSealed?: string;
}

/** The adapter boundary of ADR-0006: swapping providers replaces one implementation of this. */
export interface AuthProvider {
  authorizationUrl(input: { state: string; redirectUri: string; maxAgeZero: boolean }): string;
  authenticateWithCode(
    code: string,
    client: { ip: string; userAgent: string },
  ): Promise<SignInResult>;
  loadSession(sealed: string): Promise<LoadedSession | null>;
  listSessions(providerUserId: string): Promise<ProviderSession[]>;
  revokeSession(sid: string): Promise<void>;
  listTotpFactors(providerUserId: string): Promise<{ id: string }[]>;
  challenge(factorId: string): Promise<{ challengeId: string }>;
  verifyChallenge(challengeId: string, code: string): Promise<boolean>;
}

/**
 * Small TTL key-value store shared by every API task (D-23, ADR-0027: Valkey in production; memory
 * in tests and dev). Any store failure throws `KvUnavailableError`, which callers let propagate:
 * auth state is never guessed (fail closed, 503).
 */
export interface KvStore {
  get(key: string): Promise<string | null>;
  /** Sets only when absent; returns false if the key already exists. */
  setNx(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  delete(key: string): Promise<void>;
  /** Atomically increments and returns the new count; the TTL starts on first increment. */
  incr(key: string, ttlSeconds: number): Promise<number>;
  /** Atomically reads and deletes. */
  take(key: string): Promise<string | null>;
  /**
   * Fixed-window counter for rate limits: atomically increments and returns the count and the
   * milliseconds left in the window, which starts on the first hit.
   */
  hit(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }>;
}

export type AuthEventName =
  | 'auth.sign_in.success'
  | 'auth.sign_in.failure'
  | 'auth.sign_out'
  | 'auth.session.revoke'
  | 'auth.session.expired_idle'
  | 'auth.session.expired_absolute'
  | 'auth.session.revoked_floor'
  | 'auth.step_up.required'
  | 'auth.step_up.success'
  | 'auth.step_up.failure'
  | 'auth.step_up.grant_mismatch'
  | 'auth.factor.added'
  | 'auth.factor.removed'
  | 'auth.email.changed'
  | 'auth.link.requested'
  | 'auth.link.confirmed'
  | 'auth.link.declined'
  | 'auth.lockout'
  | 'auth.extension.paired'
  | 'auth.extension.pairing_replaced'
  | 'auth.extension_refresh'
  | 'auth.extension.refresh_reuse'
  | 'auth.extension.code_reuse'
  | 'auth.extension.revoked';

export interface AuthEvent {
  readonly name: AuthEventName;
  /** Our user id; null when the account is unknown. */
  readonly userId: string | null;
  readonly traceId: string;
  /** Session id or pairing id; never a token. */
  readonly subjectId?: string;
  readonly ip?: string;
  readonly userAgent?: string;
  readonly outcome: 'ok' | 'denied' | 'error';
  readonly detail?: string;
}

/** Writes one audit event. No emails, tokens, codes or provider ids ever go in (T-103 section 8). */
export interface AuditSink {
  record(event: AuthEvent): Promise<void>;
}

export type Clock = () => number;
