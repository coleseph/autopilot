/** Browser extension routes: pairing and token refresh (T-408). */
import {
  authExtensionPair,
  authExtensionRefresh,
  authExtensionToken,
  EXTENSION_VERSION_HEADER,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { completePairing, refresh, startPairing } from '../auth/extension-tokens.js';
import type { AuthServices } from '../auth/services.js';
import type { StepUpActor } from '../auth/step-up.js';
import type { Principal } from '../deps';
import { defineRoute } from '../routing/defineRoute';

export function registerExtensionRoutes(
  app: FastifyInstance,
  s: () => AuthServices,
  webActor: (principal: Principal | null) => StepUpActor,
): void {
  defineRoute(app, authExtensionPair, {
    handler: (ctx) =>
      startPairing(s(), {
        userId: webActor(ctx.principal).userId,
        codeChallenge: ctx.body.codeChallenge,
        deviceLabel: ctx.body.deviceLabel,
      }),
  });
  // An outdated extension build gets no new tokens (T-510 CO-8): it is told to update first.
  const versionOk = (v: string | undefined) =>
    s().extensionVersion?.check({ [EXTENSION_VERSION_HEADER]: v }) ?? Promise.resolve();
  defineRoute(app, authExtensionToken, {
    handler: async (ctx) => {
      await versionOk(ctx.extensionVersion);
      return completePairing(
        s(),
        ctx.body.code,
        ctx.body.codeVerifier,
        ctx.traceId,
        ctx.body.installationId,
      );
    },
  });
  defineRoute(app, authExtensionRefresh, {
    handler: async (ctx) => {
      await versionOk(ctx.extensionVersion);
      return refresh(s(), ctx.body.refreshToken, ctx.traceId);
    },
  });
}
