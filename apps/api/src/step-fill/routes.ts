import {
  AppError,
  applicationsReportSent,
  extensionStepFillConfirmed,
  extensionStepFillEnded,
  extensionStepFillNotice,
  extensionStepFillOpen,
  extensionStepFillPermission,
  extensionStepFillResult,
  extensionStepFillValues,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/**
 * "We fill a step, the person sends" (T-754 part 3). Every route runs in the caller's own transaction. None of them sends, presses or navigates anything: they answer and record.
 */
export function registerStepFillRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.stepFill;
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');

  defineRoute(app, extensionStepFillOpen, {
    handler: (c) => svc().open(tx(c), uid(c), c.body.url),
  });
  defineRoute(app, extensionStepFillNotice, {
    handler: (c) => svc().noticeSeen(tx(c), uid(c), c.body.system, c.body.version),
  });
  defineRoute(app, extensionStepFillPermission, {
    handler: (c) => svc().permission(tx(c), uid(c), c.body.system, c.body.granted),
  });
  defineRoute(app, extensionStepFillValues, {
    handler: (c) => svc().values(tx(c), uid(c), c.body),
  });
  defineRoute(app, extensionStepFillResult, {
    handler: (c) => svc().result(tx(c), uid(c), c.body),
  });
  defineRoute(app, extensionStepFillEnded, {
    handler: (c) => svc().ended(tx(c), uid(c), c.body.sessionId, c.body.reason),
  });
  defineRoute(app, extensionStepFillConfirmed, {
    handler: (c) => svc().confirmed(uid(c), c.body),
  });
  defineRoute(app, applicationsReportSent, {
    ownership: (t, principal, id) => svc().ownsApplication(t, principal.userId, id),
    handler: (c) => svc().reportSent(uid(c), c.params.applicationId),
  });
}
