/**
 * The hourly clean-up of way 1 (T-1014 part 4, docs/design/T-1013.md section 3.5). There ours is the
 * only copy, and the bucket deletes after 21 days whatever a row says. So every hour this looks at each
 * message in the bucket:
 * - held, and its owner was told 7 days ago or more: it goes. Nothing else ever deletes a held message.
 * - still owed to somebody after 13 days: it is written anew, and its 21 days start again.
 * - nobody sorted it within a day: it is held under its owner's name, so that they hear of it.
 * What a person of ours has to look at is counted in one log line, which pages.
 *
 * Two of these at the same time do no harm. Logs carry counts only.
 */
import {
  clearMailCopy,
  copiesDue,
  endHeldMail,
  findMailObjects,
  findMailRecipient,
  holdUnhandled,
  type DataAccess,
  type MailObjectRow,
} from '@autopilot/db';
import { currentOrigin, withSystemTrace, type Logger } from '@autopilot/observability';
import { jobMailHash, wayOfAddress } from './address.js';
import type { JobMailShelf, JobMailSorterDeps, StoredMail } from './sorter.js';

const DAY_MS = 86_400_000;
/** In days. `renew` leaves a week before the backstop of the bucket (infra: job-mail-store.ts). */
const TIDY_DAYS = { told: 7, renew: 13, unhandled: 1, untold: 8 } as const;
/** A readable copy lives this long from when it was made (the app also checks the arrival). */
const COPY_DAYS = 7;
const HEAVY_BYTES = 1024 ** 3;
const PREFIX = 'application/';

interface JobMailTidyDeps extends Pick<JobMailSorterDeps, 'key' | 'domain' | 'parse'> {
  readonly data: DataAccess;
  readonly store: JobMailShelf;
  readonly logger?: Logger;
  readonly now?: () => Date;
  /** Deletes a readable copy's object (T-1015). Absent while copies are off. */
  readonly copies?: { delete(object: string): Promise<void> };
}

interface TidyResult {
  seen: number;
  deleted: number;
  renewed: number;
  /** Held, because nobody sorted it within a day. */
  unhandled: number;
  /** No row, and it does not say whose it is. */
  lost: number;
  /** Nobody was told of it within 8 days. */
  untold: number;
  /** To be sent on for more than a day. */
  overdue: number;
  /** People with more than 1 GB held. */
  heavy: number;
  /** Could not be handled this time. The next hour tries again. */
  failed: number;
  /** Readable copies whose 7 days were over: the object deleted and the key forgotten. */
  copies: number;
}

const lookup = { scope: 'job_mail_lookup' } as const;

/** The end of one object that no row points at any more, or that every row gives up. */
async function endIfDue(
  deps: JobMailTidyDeps,
  rows: readonly MailObjectRow[],
  now: Date,
): Promise<boolean> {
  const toldBefore = new Date(now.getTime() - TIDY_DAYS.told * DAY_MS);
  const over = (r: MailObjectRow) => r.state === 'deleted' || r.state === 'sorted';
  if (
    !rows.every(
      (r) => over(r) || (r.state === 'held' && r.toldAt !== null && r.toldAt <= toldBefore),
    )
  )
    return false;
  let all = true;
  for (const r of rows.filter((x) => !over(x)))
    all &&= await deps.data.withSystemTx(
      { scope: 'job_mail', userId: r.userId, reason: 'held mail ends', trace: currentOrigin() },
      (tx) => endHeldMail(tx, r, toldBefore),
    );
  return all;
}

/** A message that no row knows. SES's word about it is lost, so nothing is sorted from it. */
async function holdOrDrop(
  deps: JobMailTidyDeps,
  key: string,
): Promise<'unhandled' | 'deleted' | 'lost' | 'gone'> {
  const bytes = await deps.store.read(key);
  if (bytes === null) return 'gone';
  const address = (await deps.parse(bytes))?.receivedFor ?? null;
  if (address === null || wayOfAddress(address, deps.domain) !== 'application') return 'lost';
  const to = await deps.data.withSystemTxIfAny(
    { ...lookup, reason: 'whose address', trace: currentOrigin() },
    (tx) => findMailRecipient(tx, jobMailHash(deps.key, 'address', address)),
    (row) => (row === null ? 0 : 1),
  );
  // Never given, given up, or its account is gone: the gate turns such mail away.
  if (to?.way !== 'application' || to.state === 'closed') return 'deleted';
  await deps.data.withSystemTx(
    { scope: 'job_mail', userId: to.userId, reason: 'mail not sorted', trace: currentOrigin() },
    (tx) => holdUnhandled(tx, { userId: to.userId, addressId: to.addressId, objectKey: key }),
  );
  return 'unhandled';
}

async function tidyOne(
  deps: JobMailTidyDeps,
  o: StoredMail,
  rows: readonly MailObjectRow[],
  now: Date,
  sum: TidyResult,
): Promise<void> {
  const olderThan = (at: Date, days: number) => now.getTime() - at.getTime() > days * DAY_MS;
  let end = false;
  if (rows.length > 0) end = await endIfDue(deps, rows, now);
  else if (!olderThan(o.writtenAt, TIDY_DAYS.unhandled)) return;
  else {
    const became = await holdOrDrop(deps, o.key);
    if (became === 'gone') return;
    if (became === 'deleted') end = true;
    else sum[became] += 1;
  }
  if (end) {
    await deps.store.delete(o.key);
    sum.deleted += 1;
    return;
  }
  if (olderThan(o.writtenAt, TIDY_DAYS.renew)) {
    await deps.store.renew(o.key);
    sum.renewed += 1;
  }
  if (rows.some((r) => r.state === 'waiting' && olderThan(r.createdAt, TIDY_DAYS.unhandled)))
    sum.overdue += 1;
  if (
    rows.some(
      (r) => r.state === 'held' && r.toldAt === null && olderThan(r.createdAt, TIDY_DAYS.untold),
    )
  )
    sum.untold += 1;
}

/** The readable copies whose 7 days are over: delete the object first, then forget the key. A failure is tried again next hour. */
async function tidyCopies(
  deps: JobMailTidyDeps,
  now: Date,
  sum: TidyResult,
  signal?: AbortSignal,
): Promise<void> {
  const copies = deps.copies;
  if (copies === undefined) return;
  const before = new Date(now.getTime() - COPY_DAYS * DAY_MS);
  const due = await deps.data.withSystemTxIfAny(
    { ...lookup, reason: 'copies due', trace: currentOrigin() },
    (tx) => copiesDue(tx, before, 500),
    (rows) => rows.length,
  );
  for (const c of due) {
    if (signal?.aborted === true) return;
    try {
      await copies.delete(c.object);
      await deps.data.withSystemTx(
        { scope: 'job_mail', userId: c.userId, reason: 'copy ends', trace: currentOrigin() },
        (tx) => clearMailCopy(tx, c),
      );
      sum.copies += 1;
    } catch (e) {
      sum.failed += 1;
      deps.logger?.warn('job mail copy not removed', {
        outcome: 'failed',
        errorCode: e instanceof Error ? e.name : 'unknown',
      });
    }
  }
}

async function tidy(deps: JobMailTidyDeps, signal?: AbortSignal): Promise<TidyResult> {
  const now = (deps.now ?? (() => new Date()))();
  const sum: TidyResult = {
    seen: 0,
    deleted: 0,
    renewed: 0,
    unhandled: 0,
    lost: 0,
    untold: 0,
    overdue: 0,
    heavy: 0,
    failed: 0,
    copies: 0,
  };
  const heldBytes = new Map<string, number>();
  for await (const page of deps.store.list(PREFIX)) {
    if (signal?.aborted === true) return sum;
    const rows = await deps.data.withSystemTxIfAny(
      { ...lookup, reason: 'whose mail', trace: currentOrigin() },
      (tx) =>
        findMailObjects(
          tx,
          page.map((o) => o.key),
        ),
      (found) => found.length,
    );
    const byKey = new Map<string, MailObjectRow[]>();
    for (const r of rows) byKey.set(r.objectKey, [...(byKey.get(r.objectKey) ?? []), r]);
    for (const o of page) {
      const own = byKey.get(o.key) ?? [];
      for (const r of own.filter((x) => x.state === 'held'))
        heldBytes.set(r.userId, (heldBytes.get(r.userId) ?? 0) + o.bytes);
      sum.seen += 1;
      try {
        await tidyOne(deps, o, own, now, sum);
      } catch (e) {
        // One message that fails must not keep the others from being renewed.
        sum.failed += 1;
        deps.logger?.warn('job mail not tidied', {
          outcome: 'failed',
          errorCode: e instanceof Error ? e.name : 'unknown',
        });
      }
    }
  }
  await tidyCopies(deps, now, sum, signal);
  sum.heavy = [...heldBytes.values()].filter((b) => b > HEAVY_BYTES).length;
  const words = (names: readonly (keyof TidyResult)[]) =>
    names.map((n) => `${n}=${String(sum[n])}`).join(' ');
  // Two lines that alarms read (infra: job-mail-service.ts): one says it ran, one asks for a person.
  if (sum.failed === 0)
    deps.logger?.info('job mail tidied', {
      count: sum.seen,
      outcome: words(['deleted', 'renewed', 'unhandled', 'copies']),
    });
  if (sum.unhandled + sum.lost + sum.untold + sum.overdue + sum.heavy > 0)
    deps.logger?.error('job mail needs a look', {
      outcome: words(['unhandled', 'lost', 'untold', 'overdue', 'heavy']),
    });
  return sum;
}

/** One pass over the bucket. An abort ends it after the page in hand. */
export const tidyJobMail = (deps: JobMailTidyDeps, signal?: AbortSignal): Promise<TidyResult> =>
  withSystemTrace('job_mail', () => tidy(deps, signal));
