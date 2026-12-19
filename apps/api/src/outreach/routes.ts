import {
  AppError,
  contactsAdd,
  contactsList,
  contactsMarkSuppressed,
  optOut,
  outreachRunsStart,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';
import { pageRequest, toPage } from '../routing/paging';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Contacts and the public recipient opt-out (T-604). */
export function registerOutreachRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.outreach;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, contactsList, {
    handler: async (c) => {
      const page = pageRequest(c.query);
      return toPage(await svc().list(tx(c), page), page);
    },
  });
  defineRoute(app, contactsAdd, {
    handler: async (c) => ({ result: await svc().add(tx(c), uid(c), c.body) }),
  });
  defineRoute(app, contactsMarkSuppressed, {
    handler: async (c) => {
      await svc().markSuppressed(tx(c), uid(c), c.body.contactId);
      return { ok: true as const };
    },
  });
  defineRoute(app, outreachRunsStart, {
    handler: async (c) => {
      const principal = need(c.principal, 'principal');
      if (principal.sid === undefined)
        throw new AppError('unauthenticated', 'a web session is required to start a run');
      const result = await svc().startRun(tx(c), principal.userId);
      if (result === 'busy')
        throw new AppError('conflict', 'an outreach run is already in progress', [
          { path: 'run', code: 'busy' },
        ]);
      if (result === 'daily_limit')
        throw new AppError('rate_limited', 'outreach runs once a day', [
          { path: 'run', code: 'daily_limit' },
        ]);
      return { result };
    },
  });
  defineRoute(app, optOut, {
    handler: async (c) => {
      await svc().optOut(c.body.email);
      return { ok: true as const };
    },
  });
}
