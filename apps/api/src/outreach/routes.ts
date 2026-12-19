import {
  AppError,
  contactsAdd,
  contactsList,
  contactsMarkSuppressed,
  optOut,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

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
    handler: async (c) => ({ items: await svc().list(tx(c)) }),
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
  defineRoute(app, optOut, {
    handler: async (c) => {
      await svc().optOut(c.body.email);
      return { ok: true as const };
    },
  });
}
