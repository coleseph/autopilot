import { clientEvents } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';
import { handleClientEvents } from './record';

/**
 * T-936 D1, D2: the phone's crash and health batches. The principal is read by the rate limiter
 * only (its key is the user); the handler never touches it, writes nothing to the database, and
 * answers 202 with an empty body.
 */
export function registerClientEventRoutes(app: FastifyInstance): void {
  defineRoute(app, clientEvents, {
    handler: (ctx) => {
      handleClientEvents(ctx.body.events, app.autopilot.logger);
      ctx.setStatus(202);
      return Promise.resolve({});
    },
  });
}
