import {
  AppError,
  applicationsDetail,
  applicationsList,
  applicationsPrepareAnswers,
  applicationsReady,
  applicationsReceipt,
  applicationsReview,
  applicationsReviewApprove,
  applicationsReviewApproveCover,
  applicationsMarkSent,
  applicationsReviewEdit,
  applicationsReviewSkip,
  applicationsSendPress,
  applicationsPressOffer,
  applicationsResumeFile,
  applicationsSend,
  applicationsSnapshot,
  applicationsWithdraw,
} from '@autopilot/contracts';
import { InvalidCursorError } from '@autopilot/db';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Application snapshot routes (T-411). Ownership is checked by the route layer before the handler runs. */
export function registerApplicationRoutes(app: FastifyInstance): void {
  registerInAppRoutes(app);
  const svc = app.autopilot.applications;
  defineRoute(app, applicationsList, {
    handler: async (c) => {
      try {
        return await svc.list(need(c.tx, 'transaction'), need(c.principal, 'principal').userId, {
          ...(c.query.cursor === undefined ? {} : { cursor: c.query.cursor }),
          ...(c.query.profileId === undefined ? {} : { profileId: c.query.profileId }),
          ...(c.query.state === undefined ? {} : { state: c.query.state }),
        });
      } catch (e) {
        if (e instanceof InvalidCursorError)
          throw new AppError('invalid_request', 'invalid cursor', [
            { path: 'cursor', code: 'invalid' },
          ]);
        throw e;
      }
    },
  });
  defineRoute(app, applicationsReady, {
    handler: async (c) =>
      svc.ready(need(c.tx, 'transaction'), need(c.principal, 'principal').userId),
  });
  defineRoute(app, applicationsDetail, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: async (c) => {
      const d = await svc.detail(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
      );
      if (d === null) throw new AppError('not_found', 'application not found');
      return d;
    },
  });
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
  // T-704 part 2: external I/O (KMS, S3), so the handler runs after the ownership transaction.
  defineRoute(app, applicationsResumeFile, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: (c) => {
      const documents = app.autopilot.documents;
      if (documents === undefined)
        throw new AppError('unavailable', 'documents are not configured');
      return documents.resumeFile(
        need(c.principal, 'principal').userId,
        c.params.applicationId,
        c.query.format,
      );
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
  defineRoute(app, applicationsMarkSent, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: (c) => svc.markSent(need(c.principal, 'principal').userId, c.params.applicationId),
  });
  defineRoute(app, applicationsReviewEdit, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: (c) =>
      svc.reviewEdit(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
        {
          clientKey: c.body.clientKey,
          baseVersion: c.body.baseVersion,
          resume: c.body.resume,
          ...(c.body.coverLetter === undefined ? {} : { coverLetter: c.body.coverLetter }),
        },
      ),
  });
  defineRoute(app, applicationsReviewApproveCover, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: (c) =>
      svc.reviewApproveCover(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
      ),
  });
  defineRoute(app, applicationsReviewApprove, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: (c) =>
      svc.reviewApprove(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
        c.body,
      ),
  });
  defineRoute(app, applicationsPressOffer, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: async (c) => {
      const view = await svc.sendView(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
      );
      if (view === null) throw new AppError('not_found', 'application not found');
      return view;
    },
  });
  defineRoute(app, applicationsSendPress, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: (c) => {
      const principal = need(c.principal, 'principal');
      // Where the person pressed comes from the session's audience, never from the request.
      return svc.sendPress(need(c.tx, 'transaction'), principal.userId, c.params.applicationId, {
        ...c.body,
        client: principal.audience === 'mobile' ? 'mobile' : 'web',
      });
    },
  });
  defineRoute(app, applicationsReviewSkip, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: (c) =>
      svc.reviewSkip(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
        c.body,
      ),
  });
}

/** T-969: an application to a job an employer wrote in the app. */
function registerInAppRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.applications;
  const ownership = (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id);
  defineRoute(app, applicationsSend, {
    ownership,
    handler: (c) => {
      const inApp = app.autopilot.inAppSend;
      if (inApp === undefined)
        throw new AppError('unavailable', 'sending in the app is not configured');
      const { userId } = need(c.principal, 'principal');
      return inApp.send(userId, c.params.applicationId, c.body);
    },
  });
  defineRoute(app, applicationsReceipt, {
    ownership,
    handler: async (c) => {
      const { userId } = need(c.principal, 'principal');
      const r = await svc.receipt(need(c.tx, 'transaction'), userId, c.params.applicationId);
      if (r === null) throw new AppError('not_found', 'no receipt for this application');
      return r;
    },
  });
  defineRoute(app, applicationsWithdraw, {
    ownership,
    handler: (c) =>
      svc.withdraw(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
      ),
  });
}
