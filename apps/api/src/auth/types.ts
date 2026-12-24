/** Ports the auth module depends on (T-103 section 2). Everything here uses our own types, never SDK types. */
import type { AuthMethod } from '@autopilot/contracts';

export interface ProviderUser {
  /** The provider's user id (WorkOS). Never leaves apps/api/src/auth and the users row. */
  readonly id: string;
  readonly email: string;
  readonly emailVerified: boolean;
  /** The profile first name, for the shell's account label. Display only: never log it. */
  readonly firstName?: string;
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

export type AuthEventName =
  | 'auth.sign_in.success'
  | 'auth.sign_in.failure'
  | 'auth.device.new'
  | 'auth.sign_out'
  | 'auth.session.revoke'
  | 'auth.session.expired_idle'
  | 'auth.session.expired_absolute'
  | 'auth.session.revoked_floor'
  /** T-810: a session or token outlived its account; the provider session is revoked. */
  | 'auth.session.account_gone'
  /** T-810: a user in the deletion grace period reached a route off the allowlist (once per session). */
  | 'auth.account.pending_deletion_refused'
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
  | 'auth.extension.revoked'
  | 'auth.mobile.paired'
  | 'auth.mobile.pairing_replaced'
  | 'auth.mobile_refresh'
  | 'auth.mobile.refresh_reuse'
  | 'auth.mobile.code_reuse'
  | 'auth.mobile.proof_invalid'
  | 'auth.mobile.proof_replay'
  | 'auth.mobile.refresh_retry'
  | 'auth.mobile.revoked'
  | 'auth.mobile.step_up'
  | 'auth.mobile.step_up_mismatch'
  | 'auth.mobile.flow_session_ended'
  | 'auth.mobile.flow_session_kept'
  | 'auth.mobile.flow_session_end_failed';

export interface AuthEvent {
  readonly name: AuthEventName;
  /** Our user id; null when the account is unknown. */
  readonly userId: string | null;
  /** Not written by the DB sink: its trace id comes from the origin in scope (T-805). */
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
