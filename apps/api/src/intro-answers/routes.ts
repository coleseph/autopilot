import {
  AppError,
  introAnswersDelete,
  introAnswersDismiss,
  introAnswersEdit,
  introAnswersList,
  introAnswersRequest,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Introduction answer routes (T-846). The version routes prove ownership first. */
export function registerIntroAnswersRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.introAnswers;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  const ownership = (t: UserTx, principal: Principal, id: string) =>
    svc().owns(t, principal.userId, id);

  defineRoute(app, introAnswersList, { handler: (c) => svc().list(tx(c), uid(c)) });
  defineRoute(app, introAnswersRequest, {
    handler: (c) => svc().request(tx(c), uid(c), c.body),
  });
  defineRoute(app, introAnswersEdit, {
    ownership,
    handler: (c) => svc().edit(tx(c), uid(c), c.params.versionId, c.body.text),
  });
  defineRoute(app, introAnswersDelete, {
    ownership,
    handler: async (c) => {
      await svc().delete(tx(c), uid(c), c.params.versionId);
      return { ok: true as const };
    },
  });
  defineRoute(app, introAnswersDismiss, {
    handler: async (c) => {
      await svc().dismiss(tx(c), uid(c), c.params.requestId);
      return { ok: true as const };
    },
  });
}
