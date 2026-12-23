import {
  AppError,
  applicationsFile,
  applicationsOutcome,
  applicationsResumeArtifact,
  applicationsUndoSubmit,
  extensionFillSession,
  jobsSave,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Browser-extension routes (T-408 §6). The fill session and outcome open their own transactions. */
export function registerExtensionRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.extension;
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');

  defineRoute(app, extensionFillSession, {
    handler: async (c) => {
      const r = await svc().fillSession(uid(c), c.body.url, c.body.embeddedIn?.host);
      // The service already validated the plan with FillPlanSchema; the contract carries it opaquely.
      return { ...r, plan: r.plan as unknown as Record<string, unknown> };
    },
  });
  defineRoute(app, applicationsOutcome, {
    ownership: (t, principal, id) => svc().ownsApplication(t, principal.userId, id),
    handler: (c) => svc().outcome(uid(c), c.params.applicationId, c.body),
  });
  defineRoute(app, applicationsUndoSubmit, {
    ownership: (t, principal, id) => svc().ownsApplication(t, principal.userId, id),
    handler: (c) => svc().undoObservedSubmit(tx(c), uid(c), c.params.applicationId),
  });
  defineRoute(app, applicationsFile, {
    ownership: (t, principal, id) => svc().ownsApplication(t, principal.userId, id),
    handler: (c) => svc().resumeFile(uid(c), c.params.applicationId, c.body.fileId),
  });
  defineRoute(app, applicationsResumeArtifact, {
    ownership: (t, principal, id) => svc().ownsApplication(t, principal.userId, id),
    handler: (c) => svc().resumeArtifact(uid(c), c.params.applicationId, c.body.fileId),
  });
  defineRoute(app, jobsSave, {
    handler: (c) => svc().saveJob(tx(c), uid(c), c.body.url, c.body.title),
  });
}
