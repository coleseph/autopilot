import {
  AppError,
  visibilityBlockSuggestions,
  visibilityGet,
  visibilityPut,
  visibilityRenew,
  visibilityWithdraw,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/**
 * Candidate visibility routes (T-975 part 3). Each one reads and writes only the caller's own rows;
 * the user comes from the session, never from the request.
 */
export function registerVisibilityRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.visibility;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, visibilityGet, { handler: (c) => svc().get(tx(c), uid(c)) });
  defineRoute(app, visibilityPut, {
    handler: (c) =>
      svc().put(tx(c), uid(c), {
        chosenFacts: c.body.chosenFacts,
        blocks: c.body.blocks,
        seen: c.body.seen,
      }),
  });
  defineRoute(app, visibilityRenew, {
    handler: async (c) => {
      const out = await svc().renew(tx(c), uid(c));
      if (out === null)
        throw new AppError('conflict', 'Visibility is not on, so there is nothing to renew');
      return out;
    },
  });
  defineRoute(app, visibilityWithdraw, { handler: (c) => svc().withdraw(tx(c), uid(c)) });
  defineRoute(app, visibilityBlockSuggestions, {
    handler: (c) => svc().blockSuggestions(tx(c), uid(c)),
  });
}
