/**
 * Employers' replies in the app (T-1015, docs/design/T-1013.md 3.5 and 5). Lists what the sorter recorded,
 * grouped: what needs the person first, the rest, rejections together and quiet, and sign-in mail apart.
 * Opens the 7-day readable copy of one message for its owner: the person's own session, in their own
 * transaction, checked for the 7 days here, audited, counted against an hourly budget, and shown as plain
 * text. The copy's key is opened by `reader`, which is the only code in this process that may.
 */
import {
  AppError,
  type JobMailGroup,
  type JobMailItem,
  type JobMailText,
} from '@autopilot/contracts';
import { findMailCopy, listJobMail, type JobMailRow, type Tx } from '@autopilot/db';
import { mailCopyRef, type MailCopyReader } from '@autopilot/crypto';
import { writeAudit } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { JobMailService } from './types';

/** A mail of any category that is held needs the person; a sign-in code and a rejection stay apart. */
export function groupOf(row: Pick<JobMailRow, 'category' | 'state'>): JobMailGroup {
  if (row.category === 'verification_code') return 'sign_in';
  if (row.state === 'held') return 'needs_you';
  switch (row.category) {
    case 'rejection':
      return 'rejections';
    case 'auto_ack':
    case 'other':
      return 'other';
    default:
      // An interview, an assessment, a recruiter, and a message that was never sorted.
      return 'needs_you';
  }
}

export function toItem(r: JobMailRow): JobMailItem {
  return {
    id: r.id,
    group: groupOf(r),
    category: r.category,
    senderDomain: r.senderDomain,
    receivedAt: r.receivedAt.toISOString(),
    state: r.state,
    heldReason: r.heldReason,
    way: r.way,
    applicationId: r.applicationId,
    toldAt: r.toldAt === null ? null : r.toldAt.toISOString(),
    readable: r.readable,
  };
}

/** Control and direction characters (they can hide or reorder text) are removed; line breaks and tabs stay. */
const HIDDEN =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;
export const plainText = (s: string): string => s.replace(HIDDEN, '');

/** Reads one sealed copy; null when the object is gone. The API's role may read and nothing else. */
export interface CopyStore {
  get(object: string): Promise<Uint8Array | null>;
}
/** Opens a message's key; KMS refuses any other person or message. */
export type CopyKeys = Pick<MailCopyReader, 'open'>;
export interface JobMailOptions {
  readonly copies?: { readonly store: CopyStore; readonly keys: CopyKeys };
  /** Counts one opening for the person; throws `rate_limited` past the hourly cap. */
  readonly budget: { take(userId: string): Promise<void> };
  readonly db: { withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T> };
}

const notFound = () => new AppError('not_found', 'Not found');

export function createJobMailService(opts: JobMailOptions): JobMailService {
  return {
    async list(tx: unknown, userId, page) {
      const rows = await listJobMail(tx as Tx, userId, page.limit + 1, page.offset);
      return rows.map(toItem);
    },
    async open(userId, id): Promise<JobMailText> {
      const copies = opts.copies;
      if (copies === undefined) throw notFound();
      await opts.budget.take(userId);
      const found = await opts.db.withUserTx(userId, async (t) => {
        const tx = t as Tx;
        const row = await findMailCopy(tx, userId, id);
        if (row === null) return null;
        // Audited in the transaction that finds it: a failed audit write ends the reading.
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'job_mail.open',
          target: { type: 'email_event', id },
        });
        return row;
      });
      if (found === null) throw notFound();
      const sealed = await copies.store.get(found.object);
      if (sealed === null) throw notFound();
      const key = await copies.keys.open(userId, id, found.wrapped);
      const body = JSON.parse(key.decryptString(mailCopyRef(userId, id), sealed)) as {
        v: number;
        fromName: string;
        fromAddress: string;
        subject: string;
        text: string;
      };
      if (body.v !== 1) throw notFound();
      return {
        id,
        fromName: plainText(body.fromName).slice(0, 500),
        fromAddress: plainText(body.fromAddress).slice(0, 320),
        subject: plainText(body.subject).slice(0, 1000),
        text: plainText(body.text).slice(0, 110_000),
        receivedAt: found.receivedAt.toISOString(),
        readableUntil: found.readableUntil.toISOString(),
      };
    },
  };
}
