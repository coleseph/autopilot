/**
 * The employer process's ports (T-965 part 2, D6). Nothing here is shared with the candidate
 * process: an employer principal is its own type, resolved from the employer cookies only, and the
 * data port opens only employer transactions.
 */
import type { EmployerAudience, OrgRole } from '@autopilot/contracts';
import type { EmployerScope, Tx } from '@autopilot/db';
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

export interface EmployerData {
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
  readonly data: EmployerData;
  readonly logger: EmployerLogger;
  /** The employer web app's origin (D1): the only CORS origin. */
  readonly webOrigin: string;
  readonly trustProxyHops: number;
  readonly hsts: boolean;
  /** 32 random bytes per call (invitation tokens). Injected so tests are deterministic. */
  readonly randomBytes: (n: number) => Uint8Array;
  /** The shared store for rate limits (T-709), as the candidate process uses. */
  readonly kv: KvStore;
  readonly now: () => number;
}
