import {
  AppError,
  experienceNotesAnswer,
  experienceNotesConfirm,
  experienceNotesCreate,
  experienceNotesCurrent,
  experienceNotesDelete,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

export function registerNoteRoutes(app: FastifyInstance): void {
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  // T-741 part 1c: the draft note ("start without a resume"). KMS runs between short transactions,
  // so these routes are `externalIo` and the service opens its own transactions.
  const notes = (): NonNullable<typeof app.autopilot.experienceNotes> => {
    const n = app.autopilot.experienceNotes;
    if (n === undefined) throw new AppError('unavailable', 'notes are not configured');
    return n;
  };
  defineRoute(app, experienceNotesCreate, { handler: (c) => notes().create(uid(c), c.body) });
  defineRoute(app, experienceNotesCurrent, {
    handler: async (c) => ({ note: await notes().current(uid(c)) }),
  });
  defineRoute(app, experienceNotesAnswer, {
    ownership: (t, p, id) => notes().ownsNote(t, p.userId, id),
    handler: (c) => notes().answer(uid(c), c.params.noteId, c.body),
  });
  defineRoute(app, experienceNotesConfirm, {
    ownership: (t, p, id) => notes().ownsNote(t, p.userId, id),
    handler: (c) => notes().confirm(uid(c), c.params.noteId, c.body),
  });
  defineRoute(app, experienceNotesDelete, {
    ownership: (t, p, id) => notes().ownsNote(t, p.userId, id),
    handler: async (c) => {
      await notes().delete(tx(c), uid(c), c.params.noteId);
      return { deleted: true as const };
    },
  });
}
