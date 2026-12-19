import {
  AppError,
  voiceBannedPut,
  voiceGet,
  voiceSamplesDelete,
  voiceSamplesPut,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Voice profile routes (T-209). Every row is the caller's own: the service reads the principal's user id inside the RLS transaction. */
export function registerVoiceRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.voice;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: { userId: string } | null }): string =>
    need(c.principal, 'principal').userId;

  defineRoute(app, voiceGet, { handler: (c) => svc.get(tx(c), uid(c)) });
  defineRoute(app, voiceBannedPut, {
    handler: (c) => svc.putBannedPhrases(tx(c), uid(c), c.body.phrases),
  });
  defineRoute(app, voiceSamplesPut, {
    handler: (c) => svc.putSamples(tx(c), uid(c), c.body.samples),
  });
  defineRoute(app, voiceSamplesDelete, { handler: (c) => svc.deleteSamples(tx(c), uid(c)) });
}
