import { AppError, insightsAccept, insightsDismiss, insightsList } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Insights routes (T-724). Every read and decision is scoped to the caller; none changes a setting. */
export function registerInsightsRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.insights;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  const decide = async (
    c: { tx: UserTx | null; principal: Principal | null; params: { insightId: string } },
    status: 'applied' | 'dismissed',
  ) => {
    const out = await svc().decide(tx(c), uid(c), c.params.insightId, status);
    if (out === null) throw new AppError('not_found', 'That suggestion is not available');
    return out;
  };

  defineRoute(app, insightsList, { handler: (c) => svc().list(tx(c), uid(c)) });
  defineRoute(app, insightsAccept, { handler: (c) => decide(c, 'applied') });
  defineRoute(app, insightsDismiss, { handler: (c) => decide(c, 'dismissed') });
}
