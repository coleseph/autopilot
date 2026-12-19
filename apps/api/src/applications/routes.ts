import {
  AppError,
  applicationsPrepareAnswers,
  applicationsReview,
  applicationsSnapshot,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Application snapshot routes (T-411). Ownership is checked by the route layer before the handler runs. */
export function registerApplicationRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.applications;
  defineRoute(app, applicationsSnapshot, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: (c) =>
      svc.snapshot(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
      ),
  });
  defineRoute(app, applicationsReview, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: async (c) => {
      const review = await svc.review(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
      );
      if (review === null) throw new AppError('not_found', 'no draft for this application yet');
      return review;
    },
  });
  defineRoute(app, applicationsPrepareAnswers, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: async (c) => {
      const result = await svc.prepareAnswers(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
      );
      if (result === 'not_found') throw new AppError('not_found', 'application not found');
      if (result === 'not_ready')
        throw new AppError('conflict', 'answers are prepared only while in review or manual prep', [
          { path: 'state', code: 'not_ready' },
        ]);
      return { result };
    },
  });
}
