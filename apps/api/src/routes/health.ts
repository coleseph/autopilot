import { healthLive, healthReady } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';

const READY_TIMEOUT_MS = 1000;

export function registerHealthRoutes(app: FastifyInstance): void {
  defineRoute(app, healthLive, { handler: () => Promise.resolve({ status: 'ok' as const }) });
  defineRoute(app, healthReady, {
    handler: async (ctx) => {
      let db: 'ok' | 'fail' = 'ok';
      try {
        await Promise.race([
          app.autopilot.db.ping(),
          new Promise((_, reject) =>
            setTimeout(() => {
              reject(new Error('timeout'));
            }, READY_TIMEOUT_MS).unref(),
          ),
        ]);
      } catch {
        db = 'fail'; // never include error text in the body
      }
      const ready = db === 'ok' && !app.autopilot.draining;
      if (!ready) ctx.setStatus(503);
      return { status: ready ? ('ok' as const) : ('not_ready' as const), checks: { db } };
    },
  });
}
