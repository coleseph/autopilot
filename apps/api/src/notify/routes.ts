import { notifyUnsubscribe } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';

/** The public unsubscribe redeem (T-717). The web page at /u/:token posts here. */
export function registerNotifyRoutes(app: FastifyInstance): void {
  defineRoute(app, notifyUnsubscribe, {
    handler: async (c) => {
      await app.autopilot.notify.unsubscribe(c.body.token, c.body.kind);
      return { ok: true as const };
    },
  });
}
