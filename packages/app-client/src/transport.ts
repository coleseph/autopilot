import type { CallFailure, ClientOptions } from '@autopilot/contracts';
import type { FailureReason } from './outcome.js';
import type { StepUpGrant } from './step-up.js';

/**
 * Everything that depends on the platform (T-904 D2): where the API is, which credentials go on a
 * call, and what to do on a 401. Web forwards cookies and CSRF; the phone sends a bearer token. The
 * package holds no credential and never calls fetch itself.
 */
export interface Transport {
  readonly kind: 'cookie' | 'bearer';
  /** null when a call may go ahead; otherwise the reason it cannot, decided before any request. */
  preflight(grant?: StepUpGrant): FailureReason | null;
  /** Options for one call: baseUrl, fetch, credential headers, and validateResponses. */
  options(grant?: StepUpGrant): Promise<ClientOptions>;
  /** n random bytes from the platform source (Web Crypto on web, expo-crypto on the phone). */
  randomBytes(n: number): Uint8Array;
  /**
   * Optional (T-805): the 32-hex trace id this call should join. Web returns the current render's
   * trace id, so every call in one render shares it. Mobile leaves it unset.
   */
  traceId?(): string | undefined;
  /**
   * Optional (T-936 D9): told once per failed call, with the contract id and the trace id the call
   * carried, so the phone can send `call.failed`. The route comes from the contract, never a string
   * a caller typed.
   */
  onCallFailed?(failure: CallFailure & { readonly traceId: string }): void;
}
