import {
  AppError,
  interviewsDismiss,
  interviewsKind,
  interviewsLink,
  interviewsList,
  interviewsPrepPack,
  interviewsPrepPackRegenerate,
  interviewsSchedule,
  interviewsThankYou,
  storiesEdit,
  storiesHide,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';
import { pageRequest, toPage } from '../routing/paging';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Interview action queue (T-506) and prep pack (T-601) routes. The id routes prove ownership first. */
export function registerInterviewRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.interviews;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  const ownership = (t: UserTx, principal: Principal, id: string) =>
    svc().owns(t, principal.userId, id);

  defineRoute(app, interviewsList, {
    handler: async (c) => {
      const page = pageRequest(c.query);
      return toPage(await svc().list(tx(c), uid(c), page), page);
    },
  });
  defineRoute(app, interviewsSchedule, {
    ownership,
    handler: (c) => svc().schedule(tx(c), uid(c), c.params.itemId, new Date(c.body.scheduledAt)),
  });
  defineRoute(app, interviewsLink, {
    ownership,
    handler: (c) => svc().link(tx(c), uid(c), c.params.itemId, c.body.applicationId),
  });
  defineRoute(app, interviewsKind, {
    ownership,
    handler: (c) => svc().setKind(tx(c), uid(c), c.params.itemId, c.body.kind),
  });
  defineRoute(app, interviewsThankYou, {
    ownership,
    handler: (c) => svc().thankYou(tx(c), uid(c), c.params.itemId),
  });
  defineRoute(app, interviewsDismiss, {
    ownership,
    handler: (c) => svc().dismiss(tx(c), uid(c), c.params.itemId),
  });

  // T-601 interview prep pack and the story bank.
  const storyOwnership = (t: UserTx, principal: Principal, id: string) =>
    svc().ownsStory(t, principal.userId, id);
  defineRoute(app, interviewsPrepPack, {
    ownership,
    handler: (c) => svc().prepPack(tx(c), uid(c), c.params.itemId),
  });
  defineRoute(app, interviewsPrepPackRegenerate, {
    ownership,
    handler: (c) => svc().regeneratePrepPack(tx(c), uid(c), c.params.itemId, c.body.stage),
  });
  defineRoute(app, storiesEdit, {
    ownership: storyOwnership,
    handler: (c) => svc().editStory(tx(c), uid(c), c.params.storyId, c.body),
  });
  defineRoute(app, storiesHide, {
    ownership: storyOwnership,
    handler: (c) => svc().hideStory(tx(c), uid(c), c.params.storyId),
  });
}
