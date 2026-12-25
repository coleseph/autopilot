import {
  AppError,
  NativePushRegisterBody,
  notificationsGetPrefs,
  notificationsNativePushStatus,
  notificationsRegisterNativePush,
  notificationsRemoveNativePush,
  notificationsSetPrefs,
  notificationsSubscribePush,
  notificationsUnsubscribePush,
  notificationsVapidKey,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal } from '../deps';
import { defineRoute } from '../routing/defineRoute';

/** The bearer's own pairing: never a body or path field (T-934). */
function pairingOf(c: { principal: Principal | null }): string {
  const p = need(c.principal, 'principal');
  if (p.audience !== 'mobile' || p.pairingId === undefined)
    throw new AppError('forbidden', 'Forbidden');
  return p.pairingId;
}

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Web push subscription routes (T-717 part 3). Both open their own transactions (KMS is I/O). */
export function registerNotificationsRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.notifications;
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  defineRoute(app, notificationsSubscribePush, {
    handler: (c) => svc().subscribePush(uid(c), c.body),
  });
  defineRoute(app, notificationsUnsubscribePush, {
    handler: (c) => svc().unsubscribePush(uid(c), c.body.endpoint),
  });
  defineRoute(app, notificationsRegisterNativePush, {
    handler: (c) => {
      const input = NativePushRegisterBody.safeParse(c.body);
      if (!input.success) throw new AppError('invalid_request', 'Invalid request');
      return svc().registerNativePush(uid(c), pairingOf(c), input.data);
    },
  });
  defineRoute(app, notificationsRemoveNativePush, {
    handler: (c) => svc().removeNativePush(c.tx, uid(c), pairingOf(c)),
  });
  defineRoute(app, notificationsNativePushStatus, {
    handler: (c) => svc().nativePushStatus(c.tx, uid(c), pairingOf(c)),
  });
  defineRoute(app, notificationsGetPrefs, {
    handler: (c) => svc().getPrefs(c.tx, uid(c)),
  });
  defineRoute(app, notificationsSetPrefs, {
    handler: (c) => svc().setPrefs(c.tx, uid(c), c.body),
  });
  defineRoute(app, notificationsVapidKey, {
    handler: () => Promise.resolve(svc().vapidKey()),
  });
}
