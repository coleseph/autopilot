import {
  AppError,
  gmailActivity,
  gmailCallbackStash,
  gmailConnectCancelMobile,
  gmailConnectComplete,
  gmailConnectCompleteMobile,
  gmailConnectStart,
  gmailConnectStartMobile,
  gmailFlowBegin,
  gmailDisconnect,
  gmailModePut,
  gmailPush,
  gmailStatus,
  gmailUndo,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal } from '../deps';
import { defineRoute } from '../routing/defineRoute';

/** The bearer's own pairing: never a body or path field (T-926 D3). */
const pairingOf = (c: { principal: Principal | null }): string => {
  if (c.principal?.audience !== 'mobile' || c.principal.pairingId === undefined)
    throw new AppError('forbidden', 'Forbidden');
  return c.principal.pairingId;
};

const uid = (c: { principal: Principal | null }): string => {
  if (c.principal === null) throw new AppError('internal', 'principal missing');
  return c.principal.userId;
};

/** The phone's connect flow (T-926). */
function registerMobileGmailRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.gmail;
  // `flow` and `stash` are public: the web server calls them with no
  // session, and each is guarded by a secret only the right browser holds (ticket, flow cookie).
  defineRoute(app, gmailConnectStartMobile, {
    handler: (c) => svc.startMobileConnect(uid(c), pairingOf(c), c.body.clientChallenge),
  });
  defineRoute(app, gmailFlowBegin, { handler: (c) => svc.beginFlow(c.body.ticket) });
  defineRoute(app, gmailCallbackStash, {
    handler: async (c) => {
      await svc.stashCallback(c.body);
      return { ok: true as const };
    },
  });
  defineRoute(app, gmailConnectCompleteMobile, {
    handler: (c) => svc.completeMobileConnect(uid(c), pairingOf(c), c.body),
  });
  defineRoute(app, gmailConnectCancelMobile, {
    handler: async (c) => {
      await svc.cancelMobileConnect(uid(c), pairingOf(c), c.body.state);
      return { ok: true as const };
    },
  });
}

/** Gmail triage routes (T-504). The service opens its own transactions (externalIo). */
export function registerInboxRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.gmail;

  defineRoute(app, gmailStatus, { handler: (c) => svc.status(uid(c)) });
  defineRoute(app, gmailConnectStart, { handler: (c) => svc.startConnect(uid(c)) });
  defineRoute(app, gmailConnectComplete, {
    handler: (c) => svc.completeConnect(uid(c), c.body),
  });
  registerMobileGmailRoutes(app);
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
