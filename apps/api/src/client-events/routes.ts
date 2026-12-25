import { clientEvents } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';
import { handleClientEvents, kvQuota } from './record';

/**
 * T-936 D1, D2: the phone's crash and health batches. The principal is read by the rate limiter
 * only (its key is the user); the handler never touches it, writes nothing to the database, and
 * answers 202 with an empty body. The user id also keys the per-user quota (record.ts), in KV only.
 */
export function registerClientEventRoutes(app: FastifyInstance): void {
  defineRoute(app, clientEvents, {
    handler: async (ctx) => {
      const withinQuota = kvQuota(app.autopilot.auth.kv, ctx.principal?.userId);
      await handleClientEvents(ctx.body.events, app.autopilot.logger, withinQuota);
      ctx.setStatus(202);
      return {};
    },
  });
}
