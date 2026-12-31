import {
  AppError,
  experienceFactCreate,
  experienceFactDelete,
  experienceFactSource,
  experienceFactUpdate,
  experienceGet,
  experienceImportsCreate,
  experienceImportsGet,
  experienceItemCreate,
  experienceItemDelete,
  experienceItemUpdate,
  experienceResumeFile,
  experienceResumeGet,
  experienceNotesAnswer,
  experienceNotesConfirm,
  experienceNotesCreate,
  experienceNotesCurrent,
  experienceNotesDelete,
  experienceScreen,
} from '@autopilot/contracts';
import { screenForOffer } from '@autopilot/core';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Experience routes (T-203). Every read and write runs in the request's RLS transaction. */
export function registerExperienceRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.experience;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  const ownsFact = (t: UserTx, p: Principal, id: string) => svc.ownsFact(t, p.userId, id);
  const ownsItem = (t: UserTx, p: Principal, id: string) => svc.ownsItem(t, p.userId, id);

  defineRoute(app, experienceImportsCreate, {
    handler: (c) => svc.createImport(tx(c), uid(c), c.body.fileId),
  });
  defineRoute(app, experienceImportsGet, {
    ownership: (t, p, id) => svc.ownsImport(t, p.userId, id),
    handler: (c) => svc.getImport(tx(c), uid(c), c.params.importId),
  });
  defineRoute(app, experienceGet, { handler: (c) => svc.bank(tx(c), uid(c)) });
  defineRoute(app, experienceFactSource, {
    ownership: ownsFact,
    handler: (c) => svc.factSource(uid(c), c.params.factId),
  });
  defineRoute(app, experienceFactUpdate, {
    ownership: ownsFact,
    handler: (c) => svc.updateFact(tx(c), uid(c), c.params.factId, c.body),
  });
  defineRoute(app, experienceFactDelete, {
    ownership: ownsFact,
    handler: async (c) => {
      await svc.deleteFact(tx(c), uid(c), c.params.factId);
      return { deleted: true as const };
    },
  });
  defineRoute(app, experienceFactCreate, {
    handler: (c) => svc.createFact(tx(c), uid(c), c.body),
  });
  defineRoute(app, experienceItemCreate, {
    handler: (c) => svc.createItem(tx(c), uid(c), c.body),
  });
  defineRoute(app, experienceItemUpdate, {
    ownership: ownsItem,
    handler: (c) => svc.updateItem(tx(c), uid(c), c.params.itemId, c.body),
  });
  defineRoute(app, experienceItemDelete, {
    ownership: ownsItem,
    handler: async (c) => {
      await svc.deleteItem(tx(c), uid(c), c.params.itemId);
      return { deleted: true as const };
    },
  });
  // T-741 part 2: the first resume from confirmed facts. Rendered on request, never stored.
  const documents = (): NonNullable<typeof app.autopilot.documents> => {
    const d = app.autopilot.documents;
    if (d === undefined) throw new AppError('unavailable', 'documents are not configured');
    return d;
  };
  defineRoute(app, experienceResumeGet, { handler: (c) => documents().firstResume(uid(c)) });
  defineRoute(app, experienceResumeFile, {
    handler: (c) => documents().firstResumeFile(uid(c), c.query.format),
  });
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
  // T-741 D11: the text without the part the screen cut. Pure; stores and logs nothing.
  defineRoute(app, experienceScreen, {
    handler: (c) => Promise.resolve(screenForOffer(c.body.text)),
  });
}
