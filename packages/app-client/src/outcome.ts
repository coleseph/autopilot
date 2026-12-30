// Moved unchanged from apps/web/src/lib/support-api.ts (T-904 D5): one outcome type and a closed
// set of failure reasons, so a screen never shows an API message or a trace id.
import { ApiError } from '@autopilot/contracts';

export type FailureReason =
  | 'signed_out'
  | 'step_up_required'
  | 'enroll_factor'
  | 'limit_reached'
  | 'invalid'
  | 'not_found'
  | 'unavailable';

export type Outcome<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: FailureReason };

export const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
export const fail = (reason: FailureReason): Outcome<never> => ({ ok: false, reason });

export function reasonOf(err: unknown): FailureReason {
  if (!(err instanceof ApiError)) return 'unavailable';
  const { code, details } = err.body.error;
  switch (code) {
    case 'unauthenticated':
      return 'signed_out';
    case 'step_up_required':
      return details?.some((d) => d.code === 'enroll_factor') === true
        ? 'enroll_factor'
        : 'step_up_required';
    case 'conflict':
      // The work for a step is not finished yet (onboarding): not a limit, and not a repeat.
      return details?.some((d) => d.code === 'precondition_unmet') === true
        ? 'invalid'
        : 'limit_reached';
    case 'rate_limited':
      return 'limit_reached';
    case 'invalid_request':
      return 'invalid';
    case 'not_found':
    case 'forbidden':
      return 'not_found';
    default:
      return 'unavailable';
  }
}
