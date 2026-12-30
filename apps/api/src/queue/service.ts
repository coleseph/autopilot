/**
 * Ranked queue service (T-311). Listing is read-only. Accepting runs, in one transaction under the
 * per-user cap lock: ownership and state checks, the fit-threshold floor, the cross-profile
 * company cooldown (the single T-202 guard), the cap decision over reservations (hard ceilings,
 * profile caps, per-board daily limit), then the insert and the `queue` transition. Concurrent
 * accepts therefore cannot exceed a cap (AC 1, AB-01).
 */
import { AppError, type PostingFormState, type QueueItem } from '@autopilot/contracts';

type KnockoutKind = QueueItem['knockouts'][number]['kind'];
const KNOCKOUT_KINDS: readonly string[] = [
  'citizenship',
  'clearance',
  'licence',
  'on_site',
  'no_sponsorship',
  'other',
];
import {
  capAllowance,
  capDecision,
  type Entitlements,
  type Limits,
  effectiveThreshold,
  fitSummary,
  LIMITS_VERSION,
  rankQueue,
} from '@autopilot/core';
import {
  applicationForMatch,
  hasApplicationForRole,
  loadEntitlements,
  loadProfileSettings,
  loadQueueCandidates,
  loadQueueMatch,
  loadReservationUsage,
  loadShelf,
  lockUserCaps,
  matchExists,
  reportPosting,
  requestPostingDetails,
  reserveQueuedApplication,
  setMatchSaved,
  skipMatch,
  type PostingFacts,
  type Tx,
  unskipMatch,
  userKnowsJob,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import { assertCompanyCooldown } from '../profiles/usage';
import type { UserTx } from '../deps';
import type { QueueService, Window } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

const CAP_MESSAGE = {
  daily_cap: 'Today’s application limit is reached for this profile or your account',
  weekly_cap: 'This week’s application limit is reached for this profile or your account',
  board_daily_limit: 'You have reached today’s limit for this job board',
} as const;

type Clock = () => Date;

/** T-852: the card's facts, from the posting's columns and the stored fit components. */
function cardFacts(facts: PostingFacts, components: unknown, savedAt: Date | null) {
  return {
    ...facts,
    pay: facts.pay === null ? null : { ...facts.pay },
    // Postings do not store a work type yet (T-830).
    workType: null,
    ...fitSummary(components),
    savedAt: savedAt?.toISOString() ?? null,
  };
}

/** Plan limits (T-508): read from the worker-written entitlements row, never from the request. */
const planLimits = (e: Entitlements): Limits => ({
  hardDaily: e.dailyCap,
  hardWeekly: e.weeklyCap,
});

async function remaining(tx: Tx, userId: string, profileId: string, caps: Window, now: Clock) {
  const limits = planLimits(await loadEntitlements(tx, userId));
  const usage = await loadReservationUsage(tx, userId, profileId, null, now());
  const left = capAllowance(
    { dailyCap: caps.day, weeklyCap: caps.week },
    usage.profile,
    usage.user,
    limits,
  );
  return { day: left.day, week: left.week };
}

/** T-821 AC 4: no application starts on a form the crawl has not read for the stored listing. */
function refuseUnreadForm(state: PostingFormState): void {
  if (state === 'reading')
    throw new AppError('conflict', "We are still reading this job's application form", [
      { path: 'job', code: 'form_being_read' },
    ]);
  if (state === 'gone')
    throw new AppError('conflict', 'This job may have closed', [
      { path: 'job', code: 'posting_gone' },
    ]);
}

async function listQueue(t: Tx, userId: string, profileId: string, limit: number, now: Clock) {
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
  return {
    items: ranked.items.map((i) => {
      const row = byMatch.get(i.matchId);
      if (row === undefined) throw new AppError('internal', 'Ranked match has no candidate row');
      return {
        matchId: i.matchId,
        jobId: i.jobId,
        title: row.title,
        company: row.company,
        ...cardFacts(row.facts, row.components, row.savedAt),
        fit: i.fit,
        strength: { score: i.strength.score, factors: { ...i.strength.factors } },
        lane: i.lane ?? 'manual',
        laneReasons: [...row.laneReasons],
        ageDays: i.daysSincePosting,
        ghostScore: row.ghostScore,
        ghostReasons: [...row.ghostReasons],
        knockouts: row.knockouts.flatMap((k) =>
          KNOCKOUT_KINDS.includes(k.kind)
            ? [{ kind: k.kind as KnockoutKind, detail: k.detail }]
            : [],
        ),
        formState: row?.formState ?? 'ready',
      };
    }),
    remaining: await remaining(
      t,
      userId,
      profileId,
      { day: settings.dailyCap, week: settings.weeklyCap },
      now,
    ),
    held: ranked.held.map((h) => ({ ...h })),
  };
}

export function createQueueService(opts: { now?: () => Date } = {}): QueueService {
  const now = opts.now ?? (() => new Date());

  return {
    ownsProfile: async (tx, userId, profileId) =>
      (await loadProfileSettings(db(tx), userId, profileId)) !== null,
    ownsMatch: (tx, userId, matchId) => matchExists(db(tx), userId, matchId),

    list: (tx, userId, profileId, limit) => listQueue(db(tx), userId, profileId, limit, now),

    async accept(tx, userId, matchId) {
      const t = db(tx);
      await lockUserCaps(t, userId);
      const match = await loadQueueMatch(t, userId, matchId);
      if (match === null) throw new AppError('not_found', 'Not found');
      if (match.profileArchived) throw new AppError('conflict', 'This profile is archived');
      const loaded = await loadProfileSettings(t, userId, match.profileId);
      if (loaded === null) throw new AppError('not_found', 'Not found');
      const { settings } = loaded;
      const caps = { day: settings.dailyCap, week: settings.weeklyCap };

      const existing = await applicationForMatch(t, userId, matchId);
      if (existing !== null)
        return {
          applicationId: existing.id,
          lane: existing.lane ?? 'manual',
          created: false,
          remaining: await remaining(t, userId, match.profileId, caps, now),
        };

      if (match.status !== 'scored' || match.fit === null || match.jobClosed)
        throw new AppError('conflict', 'This job is no longer in your queue');
      if (match.fit < effectiveThreshold(settings.fitThreshold))
        throw new AppError('conflict', 'This job is below your fit threshold');
      refuseUnreadForm(match.formState);
      // The lane on a match is provisional (T-310 match stage, never Auto); the draft stage
      // classifies again with the form, and SubmitGate again at submit time.
      // Never trust a stored Auto here: only the draft stage and SubmitGate may grant it.
      const lane = match.lane === 'auto' ? 'one_tap' : (match.lane ?? 'manual');
      // One application per role (every copy of a posting) across profiles; checked under the cap lock.
      if (await hasApplicationForRole(t, userId, match.jobId))
        throw new AppError('conflict', 'You already have an application for this job');

      await assertCompanyCooldown(
        t,
        userId,
        { companyId: match.companyId, companyName: match.companyName },
        now(),
      );
      const usage = await loadReservationUsage(t, userId, match.profileId, match.boardId, now());
      const limits = planLimits(await loadEntitlements(t, userId));
      const decision = capDecision({ dailyCap: caps.day, weeklyCap: caps.week }, usage, limits);
      if (!decision.ok)
        throw new AppError('rate_limited', CAP_MESSAGE[decision.reason], [
          { path: 'cap', code: `${decision.reason}@limits-v${String(LIMITS_VERSION)}` },
        ]);

      const applicationId = await reserveQueuedApplication(t, {
        userId,
        match,
        lane,
        trace: currentOrigin(),
      });
      return { applicationId, lane, created: true, remaining: decision.remaining };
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
