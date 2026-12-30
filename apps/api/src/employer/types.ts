/**
 * The employer process's ports (T-965 part 2, D6). Nothing here is shared with the candidate
 * process: an employer principal is its own type, resolved from the employer cookies only, and the
 * data port opens only employer transactions.
 */
import type { EmployerAudience, OrgRole } from '@autopilot/contracts';
import type { EmployerScope, EmployerSignInInput, Tx } from '@autopilot/db';
import type { AuthProvider } from '../auth/types';
import type { KvStore } from '@autopilot/kv';
import type { SetCookie } from '../auth/cookies';

export interface EmployerPrincipal {
  readonly employerUserId: string;
  readonly audience: EmployerAudience;
  /** Double-submit CSRF token bound to the employer session (as T-103 does for web). */
  readonly csrfToken: string | undefined;
  /** Opaque, for logs: never the provider session id itself. */
  readonly sessionRef: string;
}

export interface EmployerPrincipalResolver {
  /** The caller from the employer cookies, or null. Never reads a candidate cookie or token. */
  resolve(
    headers: Record<string, string | string[] | undefined>,
    cookies: SetCookie[],
    ctx: { readonly traceId: string },
  ): Promise<EmployerPrincipal | null>;
}

interface EmployerData {
  /** withEmployerTx on the employer login's pool (packages/db). */
  withEmployerTx<T>(
    scope: EmployerScope,
    fn: (tx: Tx, role: OrgRole | null) => Promise<T>,
  ): Promise<T>;
  ping(): Promise<void>;
}

export interface EmployerLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

export interface EmployerDeps {
  readonly principals: EmployerPrincipalResolver;
  /** The employer WorkOS client, keys and sign-in port (part 2b). */
  readonly auth: EmployerAuth;
  readonly data: EmployerData;
  readonly logger: EmployerLogger;
  /** The employer web app's origin (D1): the only CORS origin. */
  readonly webOrigin: string;
  readonly trustProxyHops: number;
  readonly hsts: boolean;
  /** Verifies the employer web app's signed visitor address (T-802); empty means none is trusted. */
  readonly clientAssertionKeys: readonly { readonly version: number; readonly key: Uint8Array }[];
  /** 32 random bytes per call (invitation tokens). Injected so tests are deterministic. */
  readonly randomBytes: (n: number) => Uint8Array;
  /** The shared store for rate limits (T-709), as the candidate process uses. */
  readonly kv: KvStore;
  readonly now: () => number;
}

/** Keys of the employer process only, derived from EMPLOYER_AUTH_KEY (HKDF, as T-510 CO-25). */
export interface EmployerSecrets {
  readonly contextKey: Buffer;
  /** Signs the short-lived sign-in state cookie. */
  readonly stateKey: Buffer;
  readonly csrfKey: Buffer;
  /** Hashes the provider session id into the opaque `sessionRef` logs carry. */
  readonly refKey: Buffer;
}

export interface EmployerAuth {
  /** The employer WorkOS client (its own client id, redirect URI and cookie password, D3). */
  readonly provider: AuthProvider;
  readonly secrets: EmployerSecrets;
  /** The employer web app's callback page, which hands the code to /v1/employer/auth/callback. */
  readonly redirectUri: string;
  /** employer_sign_in through the employer login (packages/db employerSignIn). */
  signIn(input: EmployerSignInInput): Promise<string | null>;
  readonly now: () => number;
}
