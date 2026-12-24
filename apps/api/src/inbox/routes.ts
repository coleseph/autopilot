import {
  AppError,
  gmailActivity,
  gmailConnectComplete,
  gmailConnectStart,
  gmailDisconnect,
  gmailModePut,
  gmailPush,
  gmailStatus,
  gmailUndo,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal } from '../deps';
import { defineRoute } from '../routing/defineRoute';

const uid = (c: { principal: Principal | null }): string => {
  if (c.principal === null) throw new AppError('internal', 'principal missing');
  return c.principal.userId;
};

/** Gmail triage routes (T-504). The service opens its own transactions (externalIo). */
export function registerInboxRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.gmail;

  defineRoute(app, gmailStatus, { handler: (c) => svc.status(uid(c)) });
  defineRoute(app, gmailConnectStart, { handler: (c) => svc.startConnect(uid(c)) });
  defineRoute(app, gmailConnectComplete, {
    handler: (c) => svc.completeConnect(uid(c), c.body),
  });
  defineRoute(app, gmailModePut, { handler: (c) => svc.setMode(uid(c), c.body.mode) });
  defineRoute(app, gmailActivity, {
    handler: async (c) => {
      const rows = await svc.activity(uid(c), c.query.limit ?? 50);
      const iso = (d: Date | null) => d?.toISOString() ?? null;
      return {
        items: rows.map((r) => ({
          ...r,
          receivedAt: iso(r.receivedAt),
          createdAt: r.createdAt.toISOString(),
          undoneAt: iso(r.undoneAt),
          undoExpiresAt: iso(r.undoExpiresAt),
        })),
      };
    },
  });
  defineRoute(app, gmailUndo, {
    handler: async (c) => {
      const application = await svc.requestUndo(uid(c), c.params.eventId);
      return { queued: true as const, application };
    },
  });
  defineRoute(app, gmailDisconnect, {
    handler: async (c) => {
      await svc.disconnect(uid(c));
      return { disconnecting: true as const };
    },
  });
  defineRoute(app, gmailPush, {
    handler: async (c) => {
      await svc.handlePush(c.authorization, c.body);
      return { ok: true as const };
    },
  });
}
