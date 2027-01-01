import {
  AppError,
  PENDING_DELETION_ROUTE_IDS,
  STEP_UP_MAX_AGE_S,
  type Audience,
  type AuthPolicy,
  type RouteContract,
} from '@autopilot/contracts';
import { safeEqual } from '../auth/cookies';
import type { Principal } from '../deps';

const AUTH_PATH_PREFIX = '/v1/auth/';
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
  // A guest route serves visitors: who they are comes from their cookie, in the handler (T-863 D9).
  if (auth.kind === 'public' || auth.kind === 'guest') return;
  if (auth.kind === 'system') throw new AppError('forbidden', 'Not available to API callers');
  if (!principal) throw new AppError('unauthenticated', 'Authentication required');
  if (!audiencesOf(auth)?.includes(principal.audience))
    throw new AppError('forbidden', 'Not allowed');
  if (principal.audience === 'web' && !SAFE_METHODS.has(method)) {
    if (!principal.csrfToken || !csrfHeader || !safeEqual(csrfHeader, principal.csrfToken)) {
      throw new AppError('forbidden', 'CSRF token missing or invalid');
    }
  }
  // A pending identity link blocks everything except the auth routes that resolve it (T-103 S4).
  if (principal.linkPending && !contract.path.startsWith(AUTH_PATH_PREFIX)) {
    throw new AppError('forbidden', 'Confirm or decline the pending account link first');
  }
  // The deletion grace period reaches only a closed list of routes, by id (T-210 3.1, T-810).
  if (principal.pendingDeletion && !PENDING_DELETION_ROUTE_IDS.has(contract.id)) {
    throw new AppError('pending_deletion', 'This account is scheduled for deletion');
  }
  if (contract.stepUp) requireStepUp(principal, nowSeconds);
}

/**
 * Throws `step_up_required` unless the truth table of T-103 section 6 holds: a fresh sign-in AND a fresh
 * grant bound to this session. For handlers whose step-up depends on the request body.
 */
export function requireStepUp(principal: Principal, nowSeconds: number): void {
  const fresh = (t: number | undefined) => t !== undefined && nowSeconds - t <= STEP_UP_MAX_AGE_S;
  if (!fresh(principal.authTime) || !fresh(principal.stepUp?.at)) {
    throw new AppError('step_up_required', 'Recent authentication required');
  }
}
