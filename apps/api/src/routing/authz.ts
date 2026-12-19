import { AppError, type Audience, type AuthPolicy, type RouteContract } from '@autopilot/contracts';
import type { Principal } from '../deps';

const STEP_UP_MAX_AGE_SECONDS = 5 * 60;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function audiencesOf(policy: AuthPolicy): Audience[] | null {
  return policy.kind === 'authenticated' || policy.kind === 'owner' ? policy.audiences : null;
}

/** Decide whether the caller may reach the route at all (before schemas or ownership run). */
export function enforceAuthn(
  contract: RouteContract,
  principal: Principal | null,
  method: string,
  csrfHeader: string | undefined,
  nowSeconds: number,
): void {
  const { auth } = contract;
  if (auth.kind === 'public') return;
  if (auth.kind === 'system') throw new AppError('forbidden', 'Not available to API callers');
  if (!principal) throw new AppError('unauthenticated', 'Authentication required');
  if (!audiencesOf(auth)?.includes(principal.audience))
    throw new AppError('forbidden', 'Not allowed');
  if (principal.audience === 'web' && !SAFE_METHODS.has(method)) {
    if (!principal.csrfToken || csrfHeader !== principal.csrfToken) {
      throw new AppError('forbidden', 'CSRF token missing or invalid');
    }
  }
  if (contract.stepUp) requireStepUp(principal, nowSeconds);
}

/** Throws `step_up_required` unless the caller authenticated strongly in the last five minutes. For handlers whose step-up depends on the request body. */
export function requireStepUp(principal: Principal, nowSeconds: number): void {
  if (!principal.authTime || nowSeconds - principal.authTime > STEP_UP_MAX_AGE_SECONDS) {
    throw new AppError('step_up_required', 'Recent authentication required');
  }
}
