/**
 * The weekly terms watcher (T-953 D5): `terms.watch`. For each page the register names it fetches the
 * page through a fetcher limited to the register's hosts, stores a hash of the normalised text, and
 * opens a review task when the page changed, has failed three runs in a row, or an entry's re-read
 * date is 30 days away or less. It never edits an entry, a confirmation or a decision: its only
 * writes are three definer functions of the `terms_watch` scope (AC 4).
 */
import { createHash } from 'node:crypto';
import type { Fetcher } from '@autopilot/sources';
import {
  termsWatchLast,
  termsWatchOverdue,
  termsWatchOpenTask,
  termsWatchRecord,
  type DataAccess,
} from '@autopilot/db';
import { currentOrigin, type Logger } from '@autopilot/observability';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';
import { normaliseTermsHtml } from './normalise.js';
import { planPageTasks, type FetchOutcome } from './plan.js';
import { termsWatchTargets, type TermsWatchTarget } from './targets.js';

/** A review task open this many days raises the overdue alarm (T-953 D5). */
const TERMS_TASK_OVERDUE_DAYS = 14;

/** The longest the stored text is kept, in characters. The hash covers the whole text. */
const TERMS_TEXT_CAP = 262_144;

export interface TermsWatchSummary {
  readonly pages: number;
  readonly failed: number;
  readonly opened: number;
}

export interface TermsWatchDeps {
  readonly data: DataAccess;
  readonly fetcher: Fetcher;
  readonly log: Pick<Logger, 'info' | 'warn'>;
  readonly now?: () => Date;
  readonly targets?: readonly TermsWatchTarget[];
  readonly signal?: AbortSignal;
}

interface Fetched {
  readonly status: number | null;
  readonly outcome: FetchOutcome;
  readonly text: string | null;
}

const FAILED: Fetched = { status: null, outcome: { ok: false }, text: null };

async function fetchPage(deps: TermsWatchDeps, url: string): Promise<Fetched> {
  try {
    const res = await deps.fetcher({ url, accept: 'text/html' }, deps.signal);
    const type = res.headers['content-type'] ?? '';
    if (res.status !== 200 || !/^text\/html|^application\/xhtml/iu.test(type))
      return { ...FAILED, status: res.status };
    const full = normaliseTermsHtml(res.body.toString('utf8'));
    const hash = createHash('sha256').update(full, 'utf8').digest('hex');
    return { status: 200, outcome: { ok: true, hash }, text: full.slice(0, TERMS_TEXT_CAP) };
  } catch {
    // A refused host, a timeout or a network error is a failed fetch, never a thrown run.
    return FAILED;
  }
}

export async function runTermsWatch(deps: TermsWatchDeps): Promise<TermsWatchSummary> {
  const trace = currentOrigin();
  const now = (deps.now ?? (() => new Date()))();
  const today = now.toISOString().slice(0, 10);
  let failed = 0;
  let opened = 0;
  const targets = deps.targets ?? termsWatchTargets();
  for (const target of targets) {
    if (deps.signal?.aborted === true) break;
    const got = await fetchPage(deps, target.url);
    if (!got.outcome.ok) failed += 1;
    opened += await deps.data.withSystemTx(
      { scope: 'terms_watch', reason: 'record a terms page fetch', trace },
      async (tx) => {
        const state = await termsWatchLast(tx, target.url);
        await termsWatchRecord(tx, {
          url: target.url,
          httpStatus: got.status,
          textHash: got.outcome.ok ? got.outcome.hash : null,
          text: got.text,
          fetchedAt: now,
        });
        const planned = planPageTasks({
          target,
          outcome: got.outcome,
          lastHash: state.lastHash,
          failuresBefore: state.failuresInARow,
          today,
        });
        let n = 0;
        for (const t of planned)
          if (await termsWatchOpenTask(tx, { url: target.url, openedAt: now, ...t })) n += 1;
        return n;
      },
    );
  }
  const overdue = await deps.data.withSystemTx(
    { scope: 'terms_watch', reason: 'list overdue terms review tasks', trace },
    (tx) => termsWatchOverdue(tx, now, TERMS_TASK_OVERDUE_DAYS),
  );
  for (const t of overdue)
    deps.log.warn('terms review task overdue', {
      event: METRIC_EVENTS.termsTaskOverdue,
      outcome: t.kind,
      ageSeconds: Math.floor((now.getTime() - t.openedAt.getTime()) / 1000),
    });
  const summary = { pages: targets.length, failed, opened };
  deps.log.info('terms watch run', { event: 'terms_watch.run', ...summary });
  return summary;
}
