/** T-991: entering an invitation before sign-in, and what a sign-up without one gets. */
import { authInvite, clientBucket } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { COOKIE, signPayload } from '../auth/cookies.js';
import { inviteHash } from '../auth/invites.js';
import { assertNotLocked, recordFailure, RULES } from '../auth/lockout.js';
import type { AuthServices } from '../auth/services.js';
import { defineRoute } from '../routing/defineRoute';

/** How long an entered invitation waits for its sign-in. */
const INVITE_TTL_S = 1800;

export function registerInviteRoute(app: FastifyInstance, s: () => AuthServices): void {
  defineRoute(app, authInvite, {
    handler: (ctx) => {
      const svc = s();
      const value = signPayload(svc.secrets.contextKey, {
        h: inviteHash(svc.secrets.inviteKey, ctx.body.code).toString('hex'),
        exp: Math.floor(svc.now() / 1000) + INVITE_TTL_S,
      });
      ctx.setCookie(COOKIE.invite, value, { maxAgeSeconds: INVITE_TTL_S });
      return Promise.resolve({ ok: true as const });
    },
  });
}

/** Before an account is made for a stranger: a locked address gets none, even with a code. */
export async function assertMayTryInvite(
  svc: AuthServices,
  ip: string,
  sid: string,
): Promise<void> {
  try {
    await assertNotLocked(svc, RULES.inviteRefused, clientBucket(ip));
  } catch (err) {
    await svc.provider.revokeSession(sid);
    throw err;
  }
}

/**
 * No account, device or session is made for this person: the event names no one and the limiter
 * counts only the address bucket. Counted and audited before the provider call, which can fail.
 */
export async function refuseUninvited(
  svc: AuthServices,
  ctx: { readonly ip: string; readonly traceId: string; clearCookie(name: string): void },
  sid: string,
): Promise<void> {
  await svc.audit.record({
    name: 'auth.sign_in.failure',
    userId: null,
    traceId: ctx.traceId,
    outcome: 'denied',
    detail: 'invite_required',
  });
  await recordFailure(svc, RULES.inviteRefused, clientBucket(ctx.ip), () => Promise.resolve());
  ctx.clearCookie(COOKIE.invite);
  await svc.provider.revokeSession(sid);
}
