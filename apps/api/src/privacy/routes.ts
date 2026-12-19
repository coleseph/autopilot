import {
  AppError,
  privacyDeletionCancel,
  privacyDeletionRequest,
  privacyDeletionStatus,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';

function uid(c: { principal: { userId: string } | null }): string {
  if (c.principal === null)
    throw new AppError('internal', 'principal missing in an authenticated route');
  return c.principal.userId;
}

/** Deletion routes (T-210). The service opens its own system-scope transactions, so the routes are externalIo. */
export function registerPrivacyRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.privacy;
  defineRoute(app, privacyDeletionRequest, { handler: (c) => svc.requestDeletion(uid(c)) });
  defineRoute(app, privacyDeletionCancel, { handler: (c) => svc.cancelDeletion(uid(c)) });
  defineRoute(app, privacyDeletionStatus, { handler: (c) => svc.deletionStatus(uid(c)) });
}
