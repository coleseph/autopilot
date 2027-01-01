import {
  AppError,
  extensionSendNext,
  extensionSendPermit,
  extensionSendRedeem,
  extensionSendResult,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal } from '../deps';
import { defineRoute } from '../routing/defineRoute';
import type { PairedBrowser } from './types';

/** The user and the browser come from the access token. A token without its pairing sends nothing. */
function browserOf(c: { principal: Principal | null }): PairedBrowser {
  const { userId, pairingId } = c.principal ?? {};
  if (userId === undefined || pairingId === undefined)
    throw new AppError('unauthenticated', 'Authentication required');
  return { userId, pairingId };
}

/** The send steps of the paired browser (T-957). Each opens its own transactions. */
export function registerExtensionSendRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.extensionSend;
  defineRoute(app, extensionSendNext, { handler: (c) => svc().next(browserOf(c), c.traceId) });
  defineRoute(app, extensionSendPermit, {
    handler: (c) => svc().permit(browserOf(c), c.body, c.traceId),
  });
  defineRoute(app, extensionSendRedeem, {
    handler: (c) => svc().redeem(browserOf(c), c.body, c.traceId),
  });
  defineRoute(app, extensionSendResult, {
    handler: async (c) => {
      await svc().result(browserOf(c), c.body);
      return { ok: true as const };
    },
  });
}
