import {
  autoAttemptBundle,
  autoAttemptResult,
  autoAttemptSubmitIntent,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';

/**
 * The Auto runner's attempt API (T-409). Public in the route table because the one-time attempt
 * token, not a session, is the credential; the service opens the user's scope itself.
 */
export function registerAutoAttemptRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.autoAttempt;
  defineRoute(app, autoAttemptBundle, {
    handler: (c) => svc.bundle(c.authorization, c.traceId),
  });
  defineRoute(app, autoAttemptSubmitIntent, {
    handler: (c) => svc.submitIntent(c.authorization, c.traceId),
  });
  defineRoute(app, autoAttemptResult, {
    handler: async (c) => {
      await svc.result(c.authorization, c.body, c.traceId);
      return { ok: true as const };
    },
  });
}
