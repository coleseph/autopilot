/**
 * Employers' replies in the app (T-1015, docs/design/T-1013.md 3.5 and 5). Lists what the sorter recorded,
 * grouped: what needs the person first, the rest, rejections together and quiet, and sign-in mail apart.
 * Opens the 7-day readable copy of one message for its owner: the person's own session, in their own
 * transaction, checked for the 7 days here, audited, counted against an hourly budget, and shown as plain
 * text. The copy's key is opened by `reader`, which is the only code in this process that may.
 */
import {
  AppError,
  type AuditAction,
  type JobMailCorrection,
  type JobMailGroup,
  type ReplyAddress,
  type JobMailItem,
  type JobMailText,
} from '@autopilot/contracts';
import {
  findMailCopy,
  jobsAddressesOf,
  listJobMail,
  readForwardingState,
  readReplyAddressChoice,
  releaseMail,
  resumeForwarding,
  setRejectionMail,
  type JobMailRow,
  type Tx,
} from '@autopilot/db';
import {
  mailCopyRef,
  type MailCopyReader,
  type MailSetupReader,
  type UserKey,
} from '@autopilot/crypto';
import {
  chooseReplyAddress,
  correctJobMail,
  generateMailFiltersXml,
  readReplyAddresses,
} from '@autopilot/inbox';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import type { UserTx } from '../deps';
import { createSetupActions } from './setup';
import type { JobMailService } from './types';

/** A mail of any category that is held needs the person; a sign-in code and a rejection stay apart. */
export function groupOf(
  row: Pick<JobMailRow, 'category' | 'state'> & { readonly heldReason?: JobMailRow['heldReason'] },
): JobMailGroup {
  if (row.category === 'verification_code') return 'sign_in';
  // A rejection kept for the summary is quiet, like any other rejection.
  if (row.state === 'held') return row.heldReason === 'rejection' ? 'rejections' : 'needs_you';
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
const isHidden = (c: number): boolean =>
  (c <= 0x1f && c !== 0x09 && c !== 0x0a && c !== 0x0d) ||
  (c >= 0x7f && c <= 0x9f) ||
  c === 0x061c ||
  (c >= 0x200b && c <= 0x200f) ||
  (c >= 0x202a && c <= 0x202e) ||
  (c >= 0x2060 && c <= 0x2069) ||
  c === 0xfeff;
export const plainText = (s: string): string =>
  Array.from(s)
    .filter((ch) => !isHidden(ch.codePointAt(0) ?? 0))
    .join('');

/** Reads one sealed copy; null when the object is gone. The API's role may read and nothing else. */
export interface CopyStore {
  get(object: string): Promise<Uint8Array | null>;
}
/** Opens a message's key; KMS refuses any other person or message. */
export type CopyKeys = Pick<MailCopyReader, 'open'>;
/** The mail domain and the key behind the address hashes. Without them the choice is not open. */
export interface ReplyAddressSetup {
  readonly domain: string;
  readonly key: Uint8Array;
  readonly keyring: { get(userId: string): Promise<UserKey> };
}

export interface JobMailOptions {
  /** T-1017: the key that opens Gmail's confirmation code; without it no set-up is open. */
  readonly setup?: Pick<MailSetupReader, 'open'>;
  readonly addresses?: ReplyAddressSetup;
  readonly copies?: { readonly store: CopyStore; readonly keys: CopyKeys };
  /** Counts one opening for the person; throws `rate_limited` past the hourly cap. */
  readonly budget: { take(userId: string): Promise<void> };
  readonly db: { withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T> };
}

const notFound = () => new AppError('not_found', 'Not found');

const closedAddress: ReplyAddress = {
  available: false,
  choice: null,
  applicationAddress: null,
  forwardingAddress: null,
  jobsAddress: null,
  waitUntil: null,
  rejectionMail: 'forward',
  forwardingPausedFor: null,
};

const shown = (
  s: {
    choice: ReplyAddress['choice'];
    applicationAddress: string | null;
    forwardingAddress: string | null;
  },
  jobsAddress: string | null,
  waitUntil: Date | null,
  forwarding: { rejectionMail: 'forward' | 'summary'; pausedFor: 'refused' | 'complaint' | null },
): ReplyAddress => ({
  available: true,
  ...s,
  rejectionMail: forwarding.rejectionMail,
  forwardingPausedFor: forwarding.pausedFor,
  jobsAddress,
  waitUntil: waitUntil === null ? null : waitUntil.toISOString(),
});

/** The person's correction of one message's category, audited in the transaction that makes it (T-1015 AC 5). */
async function correctMessage(
  db: JobMailOptions['db'],
  userId: string,
  id: string,
  category: JobMailCorrection,
) {
  return db.withUserTx(userId, async (t) => {
    const tx = t as Tx;
    const out = await correctJobMail(tx, {
      userId,
      messageId: id,
      category,
      trace: currentOrigin(),
    });
    if (out.kind === 'not_found') throw notFound();
    if (out.kind === 'unchanged') return { application: 'none' as const, changed: false };
    await writeAudit(tx, {
      userId,
      actor: `user:${userId}`,
      action: 'job_mail.correct',
      target: { type: 'email_event', id: out.eventId },
      reason: 'user_request',
    });
    return { application: out.application, changed: true };
  });
}

/** Release, the rejection choice and a restart, each audited in its own transaction (T-1016 section 6). */
function forwardingActions(db: JobMailOptions['db']) {
  const audited = (userId: string, action: AuditAction) => (t: unknown) =>
    writeAudit(t as Tx, {
      userId,
      actor: `user:${userId}`,
      action,
      target: { type: 'user', id: userId },
      reason: 'user_request',
    });
  return {
    release: (userId: string, ids: readonly string[]) =>
      db.withUserTx(userId, async (t) => {
        const released = await releaseMail(t as Tx, ids).catch((e: unknown) => {
          const why = (e as { cause?: { message?: string } }).cause?.message ?? '';
          if (why.includes('release_limit'))
            throw new AppError('rate_limited', 'Too many messages were sent on today.');
          throw e;
        });
        if (released > 0) await audited(userId, 'job_mail.release')(t);
        return { released };
      }),
    rejections: (userId: string, mode: 'forward' | 'summary') =>
      db.withUserTx(userId, async (t) => {
        await setRejectionMail(t as Tx, userId, mode);
        await audited(userId, 'job_mail.rejection_choice')(t);
        return { mode };
      }),
    resume: (userId: string) =>
      db.withUserTx(userId, async (t) => {
        await resumeForwarding(t as Tx, userId);
        await audited(userId, 'job_mail.resume')(t);
        return { resumed: true as const };
      }),
  };
}

export function createJobMailService(opts: JobMailOptions): JobMailService {
  return {
    ...forwardingActions(opts.db),
    ...createSetupActions(
      opts.setup === undefined || opts.addresses === undefined
        ? undefined
        : { keys: opts.setup, keyring: opts.addresses.keyring, db: opts.db },
    ),
    async list(tx: unknown, userId, page) {
      const rows = await listJobMail(tx as Tx, userId, page.limit + 1, page.offset);
      return rows.map(toItem);
    },
    async addressGet(userId) {
      const setup = opts.addresses;
      if (setup === undefined) return closedAddress;
      const key = await setup.keyring.get(userId);
      return opts.db.withUserTx(userId, async (t) => {
        const tx = t as Tx;
        const choice = await readReplyAddressChoice(tx, userId);
        const who = await jobsAddressesOf(tx, userId);
        return shown(
          await readReplyAddresses(tx, key, userId, choice),
          who?.jobsAddresses[0] ?? null,
          null,
          await readForwardingState(tx, userId),
        );
      });
    },
    async addressChoose(userId, choice) {
      const setup = opts.addresses;
      if (setup === undefined) throw new AppError('not_found', 'Not found');
      const user = await setup.keyring.get(userId);
      return opts.db.withUserTx(userId, async (t) => {
        const tx = t as Tx;
        const out = await chooseReplyAddress(
          tx,
          { user, address: setup.key },
          { userId, choice, domain: setup.domain },
        );
        if (out.kind === 'wait')
          return shown(
            await readReplyAddresses(tx, user, userId, await readReplyAddressChoice(tx, userId)),
            (await jobsAddressesOf(tx, userId))?.jobsAddresses[0] ?? null,
            out.nextAt,
            await readForwardingState(tx, userId),
          );
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'job_mail.address_choose',
          reason: 'user_request',
        });
        return shown(
          out.state,
          (await jobsAddressesOf(tx, userId))?.jobsAddresses[0] ?? null,
          null,
          await readForwardingState(tx, userId),
        );
      });
    },
    async filters(userId) {
      const who = await opts.db.withUserTx(userId, (t) => jobsAddressesOf(t as Tx, userId));
      const plusAddress = who?.jobsAddresses[0];
      if (plusAddress === undefined) throw notFound();
      return { fileName: 'mailFilters.xml' as const, xml: generateMailFiltersXml({ plusAddress }) };
    },
    correct: (userId, id, category) => correctMessage(opts.db, userId, id, category),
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
