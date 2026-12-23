import { AppError, applicationsCopySheet, applicationsCopySheetField } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Manual-lane copy sheet routes (T-732). Ownership is checked by the route layer before the handler runs. */
export function registerCopySheetRoutes(app: FastifyInstance): void {
  const owns = (t: UserTx, p: Principal, id: string) =>
    app.autopilot.applications.ownsApplication(t, p.userId, id);
  defineRoute(app, applicationsCopySheet, {
    ownership: owns,
    handler: (c) =>
      app.autopilot.copySheet.sheet(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
      ),
  });
  defineRoute(app, applicationsCopySheetField, {
    ownership: owns,
    handler: async (c) => ({
      fieldId: c.params.fieldId,
      value: await app.autopilot.copySheet.field(
        need(c.principal, 'principal').userId,
        c.params.applicationId,
        c.params.fieldId,
      ),
    }),
  });
}
