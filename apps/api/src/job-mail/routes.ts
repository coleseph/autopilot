import {
  AppError,
  jobMailAddressChoose,
  jobMailAddressGet,
  jobMailCorrect,
  jobMailFilters,
  jobMailList,
  jobMailOpen,
  jobMailRejections,
  jobMailRelease,
  jobMailResume,
  jobMailSetupGet,
  jobMailSetupShow,
  jobMailSetupStart,
  jobMailSetupTest,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';
import { pageRequest, toPage } from '../routing/paging';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Employers' replies (T-1015). Rows are scoped to the caller by RLS and by the user id in the query. */
export function registerJobMailRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.jobMail;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, jobMailOpen, {
    handler: (c) => svc().open(uid(c), c.params.id),
  });
  defineRoute(app, jobMailFilters, { handler: (c) => svc().filters(uid(c)) });
  defineRoute(app, jobMailAddressGet, { handler: (c) => svc().addressGet(uid(c)) });
  defineRoute(app, jobMailAddressChoose, {
    handler: (c) => svc().addressChoose(uid(c), c.body.choice),
  });
  defineRoute(app, jobMailCorrect, {
    handler: (c) => svc().correct(uid(c), c.params.id, c.body.category),
  });
  defineRoute(app, jobMailRelease, {
    handler: (c) => svc().release(uid(c), c.body.ids),
  });
  defineRoute(app, jobMailRejections, {
    handler: (c) => svc().rejections(uid(c), c.body.mode),
  });
  defineRoute(app, jobMailSetupGet, { handler: (c) => svc().setupGet(uid(c)) });
  defineRoute(app, jobMailSetupStart, { handler: (c) => svc().setupStart(uid(c)) });
  defineRoute(app, jobMailSetupTest, { handler: (c) => svc().setupTest(uid(c)) });
  defineRoute(app, jobMailSetupShow, { handler: (c) => svc().setupShow(uid(c)) });
  defineRoute(app, jobMailResume, { handler: (c) => svc().resume(uid(c)) });
  defineRoute(app, jobMailList, {
    handler: async (c) => {
      const page = pageRequest(c.query);
      return toPage(await svc().list(tx(c), uid(c), page), page);
    },
  });
}
