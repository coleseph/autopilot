import {
  AppError,
  answersList,
  answersPut,
  selfIdGet,
  selfIdPut,
  selfIdStatus,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';
import { pageRequest, toPage } from '../routing/paging';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Answer-bank and self-ID routes (T-206). Every handler scopes by the principal, never by a client-supplied user. */
export function registerAnswerRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.answers;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, answersList, {
    handler: async (c) => {
      const page = pageRequest(c.query);
      return toPage(await svc().list(tx(c), uid(c), page), page);
    },
  });
  defineRoute(app, answersPut, {
    handler: (c) => svc().put(tx(c), uid(c), c.params.intentKey, c.body.value),
  });
  defineRoute(app, selfIdStatus, { handler: (c) => svc().selfIdStatus(tx(c), uid(c)) });
  defineRoute(app, selfIdGet, {
    handler: async (c) => ({
      intentKey: c.params.intentKey,
      choices: await svc().selfIdGet(uid(c), c.params.intentKey),
    }),
  });
  defineRoute(app, selfIdPut, {
    handler: async (c) => {
      await svc().selfIdPut(uid(c), c.params.intentKey, c.body.choices);
      return { intentKey: c.params.intentKey, answered: true as const };
    },
  });
}
