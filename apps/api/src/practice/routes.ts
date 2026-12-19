import {
  AppError,
  practiceAnswer,
  practiceCreate,
  practiceDelete,
  practiceGet,
  practiceQueue,
  practiceVoiceConsent,
  practiceVoiceStatus,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Interview practice routes (T-602). The session routes prove ownership first. */
export function registerPracticeRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.practice;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  const ownership = (t: UserTx, principal: Principal, id: string) =>
    svc().owns(t, principal.userId, id);

  defineRoute(app, practiceCreate, {
    handler: (c) => svc().create(tx(c), uid(c), c.body),
  });
  defineRoute(app, practiceAnswer, {
    ownership,
    handler: (c) => svc().answer(tx(c), uid(c), c.params.sessionId, c.body),
  });
  defineRoute(app, practiceGet, {
    ownership,
    handler: (c) => svc().get(tx(c), c.params.sessionId),
  });
  defineRoute(app, practiceDelete, {
    ownership,
    handler: async (c) => {
      await svc().delete(tx(c), c.params.sessionId);
      return { ok: true as const };
    },
  });
  defineRoute(app, practiceQueue, {
    handler: async (c) => ({ items: await svc().queue(tx(c)) }),
  });
  defineRoute(app, practiceVoiceStatus, {
    handler: (c) => svc().voiceStatus(tx(c), uid(c)),
  });
  defineRoute(app, practiceVoiceConsent, {
    handler: (c) => svc().setVoiceConsent(tx(c), uid(c), c.body.granted),
  });
}
