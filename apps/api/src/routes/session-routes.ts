/** /v1/auth/sessions routes (T-103, T-906): list and revoke the user's web sessions, from web or phone. */
import {
  AppError,
  authSessionsList,
  authSessionsRevoke,
  authSessionsRevokeOthers,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { deviceLabel, ipPrefix } from '../auth/audit.js';
import type { AuthServices } from '../auth/services.js';
import type { StepUpActor } from '../auth/step-up.js';
import { clearSessionCookies } from '../auth/web-session.js';
import type { Principal } from '../deps';
import { requireStepUp } from '../routing/authz';
import { defineRoute } from '../routing/defineRoute';

/**
 * Who owns the web sessions a session route acts on (T-906). A web caller acts on its own provider
 * user and knows its current sid. A phone has no web session, so its provider user id is read from
 * the users row and no listed session is "current". The extension never reaches these routes.
 */
interface SessionOwner {
  readonly userId: string;
  readonly idpUserId: string;
  readonly sid: string | null;
}

async function sessionOwner(
  webActor: (principal: Principal | null) => StepUpActor,
  services: AuthServices,
  principal: Principal | null,
): Promise<SessionOwner> {
  if (principal?.audience === 'mobile') {
    const idpUserId = await services.identities.providerUserIdOf(principal.userId);
    if (idpUserId === null) throw new AppError('unauthenticated', 'Authentication required');
    return { userId: principal.userId, idpUserId, sid: null };
  }
  const actor = webActor(principal);
  return { userId: actor.userId, idpUserId: actor.idpUserId, sid: actor.sid };
}

type ProviderSession = Awaited<ReturnType<AuthServices['provider']['listSessions']>>[number];

/** One listed session as the API returns it: coarse device and IP prefix only. */
function sessionItem(x: ProviderSession, currentSid: string | null) {
  return {
    id: x.sid,
    current: x.sid === currentSid,
    createdAt: new Date(x.createdAt * 1000).toISOString(),
    lastActiveAt: new Date(x.lastActiveAt * 1000).toISOString(),
    authMethod: x.authMethod,
    device: deviceLabel(x.userAgent),
    ipPrefix: ipPrefix(x.ip),
  };
}

export function registerSessionRoutes(
  app: FastifyInstance,
  s: () => AuthServices,
  webActor: (principal: Principal | null) => StepUpActor,
): void {
  defineRoute(app, authSessionsList, {
    handler: async (ctx) => {
      const actor = await sessionOwner(webActor, s(), ctx.principal);
      const sessions = await s().provider.listSessions(actor.idpUserId);
      return {
        items: sessions.map((x) => sessionItem(x, actor.sid)),
      };
    },
  });

  defineRoute(app, authSessionsRevoke, {
    // Ownership is the provider's: only the caller's own sessions are revocable. Others are 404.
    ownership: async (_tx, principal, id) =>
      (
        await s().provider.listSessions((await sessionOwner(webActor, s(), principal)).idpUserId)
      ).some((x) => x.sid === id),
    handler: async (ctx) => {
      // A phone signing the user out of the web must re-prove the user first, so a stolen phone
      // token cannot lock the owner out (T-906). Web keeps its T-103 rule: no step-up for one session.
      if (ctx.principal?.audience === 'mobile')
        requireStepUp(ctx.principal, Math.floor(s().now() / 1000));
      const actor = await sessionOwner(webActor, s(), ctx.principal);
      await s().provider.revokeSession(ctx.params.sessionId);
      if (ctx.params.sessionId === actor.sid)
        for (const c of clearSessionCookies()) ctx.setCookie(c.name, c.value, c.options);
      await s().audit.record({
        name: 'auth.session.revoke',
        userId: actor.userId,
        traceId: ctx.traceId,
        subjectId: ctx.params.sessionId,
        outcome: 'ok',
      });
      return { ok: true as const };
    },
  });

  defineRoute(app, authSessionsRevokeOthers, {
    handler: async (ctx) => {
      // From a phone every web session is "other": the phone has none of its own to keep.
      const actor = await sessionOwner(webActor, s(), ctx.principal);
      const others = (await s().provider.listSessions(actor.idpUserId)).filter(
        (x) => x.sid !== actor.sid,
      );
      for (const x of others) {
        await s().provider.revokeSession(x.sid);
        await s().audit.record({
          name: 'auth.session.revoke',
          userId: actor.userId,
          traceId: ctx.traceId,
          subjectId: x.sid,
          outcome: 'ok',
        });
      }
      return { revoked: others.length };
    },
  });
}
