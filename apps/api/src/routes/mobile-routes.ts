/** Mobile app routes (T-901): pairing, token refresh and step-up through the system browser. */
import {
  AppError,
  authMobilePairStart,
  authMobileRefresh,
  authMobileStepUp,
  authMobileStepUpComplete,
  authMobileStepUpStart,
  authMobileToken,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import {
  completeMobileStepUp,
  exchangeMobileStepUp,
  startMobileStepUp,
} from '../auth/mobile-step-up.js';
import { completeMobilePairing, refreshMobile, startMobilePairing } from '../auth/mobile-tokens.js';
import type { AuthServices } from '../auth/services.js';
import type { StepUpActor } from '../auth/step-up.js';
import type { Principal } from '../deps';
import { defineRoute } from '../routing/defineRoute';

export const mobileActor = (principal: Principal | null) => {
  if (principal?.audience !== 'mobile' || !principal.pairingId)
    throw new AppError('unauthenticated', 'Authentication required');
  return { userId: principal.userId, pairingId: principal.pairingId };
};

export function registerMobileRoutes(
  app: FastifyInstance,
  s: () => AuthServices,
  webActor: (principal: Principal | null) => StepUpActor,
): void {
  // Pairing: pair/start is a web route; token and refresh are public, like the extension's: the
  // code, the PKCE verifier and the device-key proof are the credentials.
  defineRoute(app, authMobilePairStart, {
    handler: (ctx) => startMobilePairing(s(), webActor(ctx.principal), ctx.body),
  });
  defineRoute(app, authMobileToken, {
    handler: (ctx) => completeMobilePairing(s(), ctx.body, ctx.traceId),
  });
  defineRoute(app, authMobileRefresh, {
    handler: (ctx) => refreshMobile(s(), ctx.body.refreshToken, ctx.mobileProof, ctx.traceId),
  });
  // Step-up through the system browser (T-901 section 2.1).
  defineRoute(app, authMobileStepUpStart, {
    handler: (ctx) => startMobileStepUp(s(), mobileActor(ctx.principal), ctx.body.codeChallenge),
  });
  defineRoute(app, authMobileStepUpComplete, {
    handler: (ctx) => {
      const actor = webActor(ctx.principal);
      return completeMobileStepUp(
        s(),
        { userId: actor.userId, authTime: actor.authTime, stepUp: ctx.principal?.stepUp },
        ctx.body,
        ctx.traceId,
      );
    },
  });
  defineRoute(app, authMobileStepUp, {
    handler: (ctx) => exchangeMobileStepUp(s(), mobileActor(ctx.principal), ctx.body, ctx.traceId),
  });
}
