import { AppError, onboardingGet, onboardingRecordStep } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Onboarding routes (T-208). Rows are the caller's own, inside the RLS transaction. */
export function registerOnboardingRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.onboarding;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: { userId: string } | null }): string =>
    need(c.principal, 'principal').userId;

  defineRoute(app, onboardingGet, { handler: (c) => svc.get(tx(c), uid(c)) });
  defineRoute(app, onboardingRecordStep, {
    handler: (c) => svc.record(tx(c), uid(c), c.params.step, c.body.outcome),
  });
}
