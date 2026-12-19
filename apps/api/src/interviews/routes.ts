import {
  AppError,
  interviewsDismiss,
  interviewsList,
  interviewsSchedule,
  interviewsThankYou,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Interview action queue routes (T-506). The id routes prove ownership first. */
export function registerInterviewRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.interviews;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  const ownership = (t: UserTx, principal: Principal, id: string) =>
    svc().owns(t, principal.userId, id);

  defineRoute(app, interviewsList, {
    handler: async (c) => ({ items: await svc().list(tx(c), uid(c)) }),
  });
  defineRoute(app, interviewsSchedule, {
    ownership,
    handler: (c) => svc().schedule(tx(c), uid(c), c.params.itemId, new Date(c.body.scheduledAt)),
  });
  defineRoute(app, interviewsThankYou, {
    ownership,
    handler: (c) => svc().thankYou(tx(c), uid(c), c.params.itemId),
  });
  defineRoute(app, interviewsDismiss, {
    ownership,
    handler: (c) => svc().dismiss(tx(c), uid(c), c.params.itemId),
  });
}
