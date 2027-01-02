/**
 * Ranked queue service (T-311). Listing is read-only. Accepting runs, in one transaction under the
 * per-user cap lock: ownership and state checks, the fit-threshold floor, the cross-profile
 * company cooldown (the single T-202 guard), the cap decision over reservations (hard ceilings,
 * profile caps, per-board daily limit), then the insert and the `queue` transition. Concurrent
 * accepts therefore cannot exceed a cap (AC 1, AB-01).
 */
import { AppError, type QueueItem } from '@autopilot/contracts';

type KnockoutKind = QueueItem['knockouts'][number]['kind'];
const KNOCKOUT_KINDS: readonly string[] = [
  'citizenship',
  'clearance',
  'licence',
  'on_site',
  'no_sponsorship',
  'other',
];
import { fitSummary, LIMITS_VERSION, rankQueue } from '@autopilot/core';
import {
  loadProfileSettings,
  loadQueueCandidates,
  loadShelf,
  matchExists,
  reportPosting,
  requestPostingDetails,
  reservationsLeft,
  findMatchForRole,
  type RoleMatch,
  reserveFromMatch,
  setMatchSaved,
  skipMatch,
  type PostingFacts,
  type ReserveRefusal,
  type Tx,
  unskipMatch,
  userKnowsJob,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import { cooldownRefusal } from '../profiles/usage';
import type { UserTx } from '../deps';
import { sendHowFor, unknownsIn, type SendHowDeps } from './send-how';
import type { QueueService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

const CAP_MESSAGE = {
  daily_cap: 'Today’s application limit is reached for this profile or your account',
  weekly_cap: 'This week’s application limit is reached for this profile or your account',
  board_daily_limit: 'You have reached today’s limit for this job board',
} as const;

type Clock = () => Date;

/** T-830: how each stored employment type reads on a card. */
const WORK_TYPE_LABEL: Readonly<Record<string, string>> = {
  full_time: 'Full time',
  part_time: 'Part time',
  contract: 'Contract',
  internship: 'Internship',
  temporary: 'Temporary',
};

/** T-852: the card's facts, from the posting's columns and the stored fit components. */
function cardFacts(facts: PostingFacts, components: unknown, savedAt: Date | null) {
  const { employmentType, ...shown } = facts;
  return {
    ...shown,
    pay: facts.pay === null ? null : { ...facts.pay },
    workType: employmentType === null ? null : (WORK_TYPE_LABEL[employmentType] ?? null),
    ...fitSummary(components),
    savedAt: savedAt?.toISOString() ?? null,
  };
}

/** Plan limits (T-508): read from the worker-written entitlements row, never from the request. */
/** The match Apply may take, or the refusal: not scored yet, or only copies the queue would not offer. */
function roleMatchId(found: RoleMatch): string {
  if (found.kind === 'match') return found.matchId;
  if (found.kind === 'none') {
    throw new AppError('conflict', 'This job has not been scored for this profile yet', [
      { path: 'role', code: 'not_scored' },
    ]);
  }
  throw new AppError('conflict', 'This job cannot be applied to from here', [
    { path: 'role', code: 'not_offered' },
  ]);
}

/** The response for each refusal of a reservation; the words and codes are the API's own. */
function refusalError(r: ReserveRefusal): AppError {
  switch (r.code) {
    case 'not_found':
      return new AppError('not_found', 'Not found');
    case 'profile_archived':
      return new AppError('conflict', 'This profile is archived');
    case 'not_in_queue':
      return new AppError('conflict', 'This job is no longer in your queue');
    case 'below_threshold':
      return new AppError('conflict', 'This job is below your fit threshold');
    // T-821 AC 4: no application starts on a form the crawl has not read for the stored listing.
    case 'form_being_read':
      return new AppError('conflict', "We are still reading this job's application form", [
        { path: 'job', code: 'form_being_read' },
      ]);
    case 'posting_gone':
      return new AppError('conflict', 'This job may have closed', [
        { path: 'job', code: 'posting_gone' },
      ]);
    case 'role_exists':
      return new AppError('conflict', 'You already have an application for this job', [
        { path: 'job', code: 'role_exists' },
      ]);
    case 'company_cooldown':
      return cooldownRefusal(r.until);
    default:
      return new AppError('rate_limited', CAP_MESSAGE[r.code], [
        { path: 'cap', code: `${r.code}@limits-v${String(LIMITS_VERSION)}` },
      ]);
  }
}

type Ranked = ReturnType<typeof rankQueue>['items'][number];
type Candidate = Awaited<ReturnType<typeof loadQueueCandidates>>[number];

function queueItem(i: Ranked, row: Candidate, sendHow: QueueItem['sendHow']): QueueItem {
  return {
    matchId: i.matchId,
    jobId: i.jobId,
    title: row.title,
    company: row.company,
    ...cardFacts(row.facts, row.components, row.savedAt),
    fit: i.fit,
    strength: { score: i.strength.score, factors: { ...i.strength.factors } },
    lane: i.lane ?? 'manual',
    sendHow,
    laneReasons: [...row.laneReasons],
    ageDays: i.daysSincePosting,
    ghostScore: row.ghostScore,
    ghostReasons: [...row.ghostReasons],
    knockouts: row.knockouts.flatMap((k) =>
      KNOCKOUT_KINDS.includes(k.kind) ? [{ kind: k.kind as KnockoutKind, detail: k.detail }] : [],
    ),
    formState: row.formState,
  };
}

async function listQueue(
  t: Tx,
  userId: string,
  profileId: string,
  limit: number,
  now: Clock,
  how: Pick<SendHowDeps, 'readyAdapters'>,
) {
  const loaded = await loadProfileSettings(t, userId, profileId);
  if (loaded === null) throw new AppError('not_found', 'Not found');
  const { settings } = loaded;
  const candidates = await loadQueueCandidates(t, userId, profileId, now());
  const ranked = rankQueue(candidates, { fitThreshold: settings.fitThreshold, limit });
  const byMatch = new Map(candidates.map((c) => [c.matchId, c]));
  // T-821: the forms this person is looking at are read first (at most 20 a view, best first).
  await requestPostingDetails(
    t,
    ranked.items.flatMap((i) => (byMatch.get(i.matchId)?.formState === 'reading' ? [i.jobId] : [])),
  );
  const sendHow = await sendHowFor(
    t,
    userId,
    profileId,
    ranked.items.map((i) => ({
      matchId: i.matchId,
      jobId: i.jobId,
      fit: i.fit,
      knockoutUnknowns: unknownsIn(byMatch.get(i.matchId)?.components),
    })),
    { readyAdapters: how.readyAdapters, now },
  );
  return {
    items: ranked.items.map((i) => {
      const row = byMatch.get(i.matchId);
      if (row === undefined) throw new AppError('internal', 'Ranked match has no candidate row');
      return queueItem(i, row, sendHow.get(i.matchId) ?? 'fill_you_submit');
    }),
    remaining: await reservationsLeft(
      t,
      userId,
      profileId,
      { dailyCap: settings.dailyCap, weeklyCap: settings.weeklyCap },
      now(),
    ),
    held: ranked.held.map((h) => ({ ...h })),
  };
}

export function createQueueService(
  opts: { now?: () => Date; readyAdapters?: ReadonlySet<string> } = {},
): QueueService {
  const now = opts.now ?? (() => new Date());
  const readyAdapters = opts.readyAdapters ?? new Set<string>();

  return {
    ownsProfile: async (tx, userId, profileId) =>
      (await loadProfileSettings(db(tx), userId, profileId)) !== null,
    ownsMatch: (tx, userId, matchId) => matchExists(db(tx), userId, matchId),

    list: (tx, userId, profileId, limit) =>
      listQueue(db(tx), userId, profileId, limit, now, { readyAdapters }),

    async accept(tx, userId, matchId) {
      // The checks live in @autopilot/db `reserveFromMatch`, shared with the automatic placer
      // (T-956 part 4). A stored Auto is never trusted here: only the draft step may grant it.
      const r = await reserveFromMatch(db(tx), {
        userId,
        matchId,
        by: 'user',
        now: now(),
        trace: currentOrigin(),
      });
      if (!r.ok) throw refusalError(r.refusal);
      return {
        applicationId: r.applicationId,
        lane: r.lane,
        created: r.created,
        remaining: r.remaining,
      };
    },

    async acceptRole(tx, userId, profileId, roleId) {
      // Never creates a match, and takes none the queue would not offer (flagged, reported, unseen board).
      const found = await findMatchForRole(db(tx), userId, profileId, roleId);
      return this.accept(tx, userId, roleMatchId(found));
    },

    ownsJob: (tx, userId, jobId) => userKnowsJob(db(tx), userId, jobId),

    async reportPosting(tx, userId, jobId, report) {
      const t = db(tx);
      const created = await reportPosting(t, {
        userId,
        jobId,
        reason: report.reason,
        note: report.note ?? null,
      });
      // The audit row names the job only; the reason and note stay in posting_reports (S1).
      if (created)
        await writeAudit(t, {
          userId,
          actor: `user:${userId}`,
          action: 'posting.reported',
          target: { type: 'job', id: jobId },
          reason: 'user_request',
        });
      return { created };
    },

    async shelf(tx, userId, profileId, kind) {
      const rows = await loadShelf(db(tx), userId, profileId, kind, now());
      return rows.map((r) => ({
        matchId: r.matchId,
        jobId: r.jobId,
        title: r.title,
        company: r.company,
        ...cardFacts(r.facts, r.components, r.savedAt),
        fit: r.fit,
        ageDays: r.ageDays,
        skippedAt: r.skippedAt?.toISOString() ?? null,
      }));
    },

    async save(tx, userId, matchId, saved) {
      if (!(await setMatchSaved(db(tx), userId, matchId, saved)))
        throw new AppError('not_found', 'Not found');
    },

    async unskip(tx, userId, matchId) {
      if (!(await unskipMatch(db(tx), userId, matchId, now())))
        throw new AppError('conflict', 'This job can no longer be brought back');
    },

    async skip(tx, userId, matchId, reason) {
      const ok = await skipMatch(db(tx), userId, matchId, reason);
      if (!ok) throw new AppError('conflict', 'This job is no longer in your queue');
    },
  };
}
