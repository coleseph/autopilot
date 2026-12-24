import {
  AppError,
  privacyDeletionCancel,
  privacyDeletionRequest,
  privacyDeletionStatus,
  privacyExportDownload,
  privacyExportRequest,
  privacyExportStatus,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';

function uid(c: { principal: { userId: string } | null }): string {
  if (c.principal === null)
    throw new AppError('internal', 'principal missing in an authenticated route');
  return c.principal.userId;
}

/** Deletion and export routes (T-210). The service opens its own transactions, so the routes are externalIo. */
export function registerPrivacyRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.privacy;
  defineRoute(app, privacyDeletionRequest, {
    // Keep the sign-in the request came from: the web session, or the phone's pairing (T-906).
    handler: (c) =>
      svc.requestDeletion(uid(c), {
        sessionId: c.principal?.sid ?? null,
        pairingId: c.principal?.audience === 'mobile' ? (c.principal.pairingId ?? null) : null,
      }),
  });
  defineRoute(app, privacyDeletionCancel, { handler: (c) => svc.cancelDeletion(uid(c)) });
  defineRoute(app, privacyDeletionStatus, { handler: (c) => svc.deletionStatus(uid(c)) });
  defineRoute(app, privacyExportRequest, { handler: (c) => svc.requestExport(uid(c)) });
  defineRoute(app, privacyExportStatus, { handler: (c) => svc.exportStatus(uid(c)) });
  defineRoute(app, privacyExportDownload, {
    ownership: (tx, p, id) => svc.ownsExport(tx, p.userId, id),
    handler: (c) => svc.downloadExport(uid(c), c.params.exportId),
  });
}
