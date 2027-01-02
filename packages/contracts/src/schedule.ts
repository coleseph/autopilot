/**
 * Scheduled job catalog (T-703, launch gate CO-13). Each cross-user job, the worker role that may
 * run it, its cadence and its timeout. The worker scheduler claims one run per job per period
 * through a `job_runs` lease (FOR UPDATE SKIP LOCKED), so with any number of worker tasks a job
 * runs once per period. The scheduler flags a registered job with no success in two periods
 * (`scheduler.stale`), and infra alarms on it.
 *
 * A job not listed here is refused by both roles (default deny); a new job is added here first.
 */
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

export type ScheduledJobRole = 'general' | 'privacy' | 'gmail';

export interface ScheduledJobSpec {
  readonly role: ScheduledJobRole;
  /** Period between runs. A run after downtime happens once, then the period resumes. */
  readonly everyMs: number;
  /** A run longer than this is abandoned and recorded as `timeout`; the lease ends a little after. */
  readonly timeoutMs: number;
  /** Roadmap item that owns the job. */
  readonly item: string;
  /**
   * When set, the job is stale after this long without a success instead of two periods. For a
   * job whose run is a long poll, so that its period is only the pause between polls.
   */
  readonly staleAfterMs?: number;
}

export const SCHEDULED_JOBS = Object.freeze({
  /** T-210: starts `account.deletion` for each request whose grace period has ended. */
  'privacy.deletion_scheduler': {
    role: 'privacy',
    everyMs: HOUR_MS,
    timeoutMs: 10 * MINUTE_MS,
    item: 'T-210',
  },
  /** T-210: age-based retention purge under the `retention_purge` scope. */
  'privacy.retention_purge': {
    role: 'privacy',
    everyMs: DAY_MS,
    timeoutMs: 30 * MINUTE_MS,
    item: 'T-210',
  },
  /** T-512 (CO-15): reviews each issued break-glass request's pgaudit lines. */
  'privacy.breakglass_review': {
    role: 'privacy',
    everyMs: HOUR_MS,
    timeoutMs: 15 * MINUTE_MS,
    item: 'T-512',
  },
  /** T-602 (CO-14): deletes every version of practice audio past retention. */
  'privacy.audio_sweep': {
    role: 'privacy',
    everyMs: 15 * MINUTE_MS,
    timeoutMs: 10 * MINUTE_MS,
    item: 'T-602',
  },
  /** T-716 (AC 4): removes pending uploads older than 24 h with every quarantine version. */
  'privacy.files_sweep': {
    role: 'privacy',
    everyMs: HOUR_MS,
    timeoutMs: 30 * MINUTE_MS,
    item: 'T-716',
  },
  /**
   * T-863 (AC 4): removes visitors without an account 24 hours after their last action, file first.
   * A run that could not delete a file fails, so `scheduler.stale` alarms after two periods.
   */
  'privacy.guest_sweep': {
    role: 'privacy',
    everyMs: 15 * MINUTE_MS,
    timeoutMs: 10 * MINUTE_MS,
    item: 'T-863',
  },
  /**
   * T-969: shreds withdrawn copies whose hold is over, then deletes stored files that no copy names and
   * that are older than a day. A run that could not delete a file fails.
   */
  'privacy.shared_copy_sweep': {
    role: 'privacy',
    everyMs: DAY_MS,
    timeoutMs: 30 * MINUTE_MS,
    item: 'T-969',
  },
  /** T-602 (AC 5): records whether the AWS AI services opt-out policy is in effect. */
  'privacy.ai_optout_check': {
    role: 'privacy',
    everyMs: DAY_MS,
    timeoutMs: 5 * MINUTE_MS,
    item: 'T-602',
  },
  /**
   * T-706: moves applications on a closed job to needs_you (`job_closed`). Not a privacy job: it
   * holds no data key and deletes nothing, so it runs in the general service.
   */
  'discovery.closed_job_sweep': {
    role: 'general',
    everyMs: 15 * MINUTE_MS,
    timeoutMs: 10 * MINUTE_MS,
    item: 'T-706',
  },
  /**
   * T-827: clears the text of jobs closed for 30 days that nobody uses and deletes model readings no
   * job refers to. Public postings only, so it runs in the general service.
   */
  'discovery.archive_jobs': {
    role: 'general',
    everyMs: DAY_MS,
    timeoutMs: 30 * MINUTE_MS,
    item: 'T-827',
  },
  /**
   * T-956 part 6: finds applications left in `drafted` with no workflow to move them on (a run
   * that ended in an error, a dead preparation row) and queues their preparation again; after
   * three tries it tells the person. Ids only across users; it holds no data key.
   */
  'applications.drafted_recovery': {
    role: 'general',
    everyMs: 10 * MINUTE_MS,
    timeoutMs: 5 * MINUTE_MS,
    item: 'T-956',
  },
  /**
   * T-717: drains the SES bounce and complaint queue into the email suppression list. Each run
   * long-polls for up to 20 s, so the period is only the pause between polls.
   */
  'notify.ses_events': {
    role: 'general',
    everyMs: 1000,
    timeoutMs: 2 * MINUTE_MS,
    staleAfterMs: 15 * MINUTE_MS,
    item: 'T-717',
  },
  /**
   * T-728 gap: seeds the Question Intent Library (question_intents, intent_lexicon) in the
   * `intent_catalog` scope. Idempotent; the first run after a deploy fills an empty catalog.
   */
  'intents.seed_catalog': {
    role: 'general',
    everyMs: HOUR_MS,
    timeoutMs: 5 * MINUTE_MS,
    item: 'T-728',
  },
  /**
   * T-989: loads the curated job title list, which the title search in the first steps reads. It writes
   * only rows that differ; the first run after a deploy fills an empty database.
   */
  'titles.seed_catalog': {
    role: 'general',
    everyMs: HOUR_MS,
    timeoutMs: 5 * MINUTE_MS,
    item: 'T-989',
  },
  // T-950 part 3: the crawl is no longer a scheduled job. The `crawl` worker role runs one loop per
  // lane (apps/workers/src/discovery/lane-loop.ts); the health pass below leases boards the same way.
  /**
   * T-953: fetches each terms page the register names, stores a hash of its text, and opens a review
   * task when a page changed, stays unreachable, or an entry's re-read date is near. It never changes
   * an entry or a confirmation. Runs weekly; the first run after a deploy takes the baseline.
   */
  'terms.watch': {
    role: 'general',
    everyMs: WEEK_MS,
    timeoutMs: 10 * MINUTE_MS,
    item: 'T-953',
  },
  /** T-963: brings every live saved search up to the newest indexed job and records the alerts it finds. */
  'saved_search.match': {
    role: 'general',
    everyMs: 10 * MINUTE_MS,
    timeoutMs: 8 * MINUTE_MS,
    item: 'T-963',
  },
  /** T-963: tells people about new matches for their saved searches, by email or push, as each search's cadence allows. */
  'saved_search.notify': {
    role: 'general',
    everyMs: 15 * MINUTE_MS,
    timeoutMs: 10 * MINUTE_MS,
    item: 'T-963',
  },
  /** T-975: recounts the visible shared candidate cards so the builder and the candidate screen read fresh group sizes. */
  'visibility.card_stats': {
    role: 'general',
    everyMs: 15 * MINUTE_MS,
    timeoutMs: 5 * MINUTE_MS,
    item: 'T-975',
  },
  /**
   * T-975 part 3: removes expired shared candidate cards and marks the candidates' rows expired
   * (design D5). Every minute; an alarm fires when the lag since `expires_at` passes 120 seconds.
   */
  'visibility.expire': {
    role: 'general',
    everyMs: MINUTE_MS,
    timeoutMs: 45_000,
    item: 'T-975',
  },
  /**
   * T-837 part 3c (W2's condition): moves every waitlist offer that ran out to the next person in
   * its queue, or opens the slot again. Offers last at least ten minutes, so two minutes is prompt.
   */
  'events.offer_sweep': {
    role: 'general',
    everyMs: 2 * MINUTE_MS,
    timeoutMs: 90_000,
    item: 'T-837',
  },
  /**
   * T-304: board health pass (dead or moved boards), using the crawl runtime's fetcher. T-829: every
   * hour, 200 boards, so a board nobody crawls has a result at most a week old; a retired board is
   * probed once a month.
   */
  'discovery.registry_health': {
    role: 'general',
    everyMs: HOUR_MS,
    timeoutMs: 30 * MINUTE_MS,
    item: 'T-304',
  },
  /**
   * T-971 D3: reads the newest Common Crawl URL index for hiring-system board addresses, 200
   * requests a run. Registered only when SOURCE_FINDERS is on (off by default), like the two below.
   */
  'source_finder.common_crawl': {
    role: 'general',
    everyMs: DAY_MS,
    timeoutMs: 25 * MINUTE_MS,
    item: 'T-971',
  },
  /** T-971 D3: looks for a careers link on the homepage of 500 companies that have no live board. */
  'source_finder.homepage': {
    role: 'general',
    everyMs: 6 * HOUR_MS,
    timeoutMs: 35 * MINUTE_MS,
    item: 'T-971',
  },
  /** T-971 D3: proposes sources from addresses already in our data. It fetches nothing. */
  'source_finder.posting_link': {
    role: 'general',
    everyMs: HOUR_MS,
    timeoutMs: 6 * MINUTE_MS,
    item: 'T-971',
  },
  /**
   * T-971 D4: checks up to 50 proposed sources (allowed, live, has jobs, not known already); one
   * that passes becomes a board, due in its normal lane. Registered only when SOURCE_FINDERS is on.
   */
  'source_finder.check': {
    role: 'general',
    everyMs: 30 * MINUTE_MS,
    timeoutMs: 20 * MINUTE_MS,
    item: 'T-971',
  },
  /**
   * T-971 D6: counts the week that just ended (added, rejected, duplicates, dead share, budget
   * use), stores it and logs it. Daily, so a missed Monday is caught up; it rewrites the same week.
   */
  'source_finder.weekly_report': {
    role: 'general',
    everyMs: DAY_MS,
    timeoutMs: 5 * MINUTE_MS,
    item: 'T-971',
  },
  /**
   * T-824: reads title, level, place, work type and pay of every stored job by fixed rules, until
   * none waits. The first step after the crawl, so it runs every few seconds. No model, no budget.
   */
  'discovery.rules': {
    role: 'general',
    everyMs: 15_000,
    timeoutMs: 10 * MINUTE_MS,
    staleAfterMs: 15 * MINUTE_MS,
    item: 'T-824',
  },
  /** T-306: model enrichment of the jobs somebody targets, paced by the day's budget. */
  'discovery.enrich': {
    role: 'general',
    everyMs: 5 * MINUTE_MS,
    timeoutMs: 4 * MINUTE_MS,
    item: 'T-306',
  },
  /**
   * T-713 part 3b: collects finished enrichment batches, upgrades their jobs, and submits the next
   * set of backlog jobs. Registered only when ENRICH_BATCH is on (off by default).
   */
  'discovery.enrich_batch': {
    role: 'general',
    everyMs: 15 * MINUTE_MS,
    timeoutMs: 10 * MINUTE_MS,
    item: 'T-713',
  },
  /** T-308, T-824: embeds open jobs that have no current embedding, until none is left. */
  'discovery.embed_jobs': {
    role: 'general',
    everyMs: 2 * MINUTE_MS,
    timeoutMs: 10 * MINUTE_MS,
    staleAfterMs: 15 * MINUTE_MS,
    item: 'T-308',
  },
  /** T-307, T-824: duplicates, ghost score, role and search row, until no job waits. */
  'discovery.dedupe': {
    role: 'general',
    everyMs: 30_000,
    timeoutMs: 15 * MINUTE_MS,
    staleAfterMs: 20 * MINUTE_MS,
    item: 'T-307',
  },
  /** CO-16 part 2: scores new and edited postings for scam signals; a flagged posting leaves every feed. */
  'discovery.scam_score': {
    role: 'general',
    everyMs: 10 * MINUTE_MS,
    timeoutMs: 5 * MINUTE_MS,
    item: 'T-307',
  },
  /** T-961 D4: refreshes search rows a writer missed; any repair alarms. */
  'job_search.reconcile': {
    role: 'general',
    everyMs: 10 * MINUTE_MS,
    timeoutMs: 5 * MINUTE_MS,
    item: 'T-961',
  },
  /**
   * T-705: turns requested profiles and profiles with a newly enriched job on one of their titles
   * into match runs (app_match_fanout): per profile and database hour, at most one edit run and
   * one cycle run. Up to 20 batches of 500 profiles per run, stalest first; the rest roll to the
   * next run.
   */
  'match.fanout': {
    role: 'general',
    everyMs: 10 * MINUTE_MS,
    timeoutMs: 5 * MINUTE_MS,
    item: 'T-705',
  },
  /**
   * T-828 D5: every ten minutes writes the hour's row of crawl_measures per hiring system and sets the
   * coverage, freshness, searchable, closed and stale-host gauges the crawl alarms read (scope `discovery`).
   */
  'crawl.measures': {
    role: 'general',
    everyMs: 10 * MINUTE_MS,
    timeoutMs: 2 * MINUTE_MS,
    item: 'T-828',
  },
  /**
   * T-718 D5: one aggregate read a minute sets the database gauges (outbox lag, scheduler ages,
   * board freshness, drafting backlog) through app_ops_snapshot.
   */
  'ops.metrics_snapshot': {
    role: 'general',
    everyMs: MINUTE_MS,
    timeoutMs: 20_000,
    item: 'T-718',
  },
  /**
   * T-959 part 2 (D7): once a day, measures automatic sends against hand sends for each hiring
   * system and route, records the day, and closes a route whose employer confirmations dropped or
   * that had an incident. It never widens a route.
   */
  'send.route_health': {
    role: 'general',
    everyMs: DAY_MS,
    timeoutMs: 5 * MINUTE_MS,
    item: 'T-959',
  },
  /** T-957 (D6): settles browser sends nobody reported on for 15 minutes; never sends anything. */
  'send.extension_sweep': {
    role: 'general',
    everyMs: MINUTE_MS,
    timeoutMs: 50_000,
    item: 'T-957',
  },
  /**
   * T-754 D16: reads the counts of visible checks, block pages and tagged applications for each
   * system where we fill and the person sends, and closes a fill switch to `nobody` when the rule
   * says so. It never opens or widens a switch.
   */
  'send.fill_health': {
    role: 'general',
    everyMs: 10 * MINUTE_MS,
    timeoutMs: 2 * MINUTE_MS,
    item: 'T-754',
  } /**
   * CO-20: copies audit_events and staff_audit_events (pseudonymised) to the Object Lock store.
   * Registered only where AUDIT_EXPORT_BUCKET is set. Single writer: the scheduler lease.
   */,
  'audit.export': {
    role: 'general',
    everyMs: 5 * MINUTE_MS,
    timeoutMs: 4 * MINUTE_MS,
    item: 'T-112',
  },

  /** CO-20: daily check that every audit row behind the export cursor was exported. */
  'audit.export_reconcile': {
    role: 'general',
    everyMs: 24 * 60 * MINUTE_MS,
    timeoutMs: 2 * MINUTE_MS,
    item: 'T-112',
  },
  /**
   * T-504: polling fallback for mailboxes and Gmail watch renewal. Opens refresh tokens, so it runs
   * in the gmail service, the only one that can decrypt them (CO-18, TM-INB-01).
   */
  'inbox.gmail_poll': {
    role: 'gmail',
    everyMs: 15 * MINUTE_MS,
    timeoutMs: 10 * MINUTE_MS,
    item: 'T-504',
  },
  /** T-508: nightly re-sync of plans from Stripe for drifted accounts. */
  'billing.reconcile': {
    role: 'general',
    everyMs: DAY_MS,
    timeoutMs: 30 * MINUTE_MS,
    item: 'T-508',
  },
  /** T-508 section 8: reports metered usage to Stripe every 10 minutes (meter.ts). */
  'billing.meter_report': {
    role: 'general',
    everyMs: 10 * MINUTE_MS,
    timeoutMs: 8 * MINUTE_MS,
    item: 'T-508',
  },
} as const satisfies Record<string, ScheduledJobSpec>);

export type ScheduledJobName = keyof typeof SCHEDULED_JOBS;
export const SCHEDULED_JOB_NAMES = Object.keys(SCHEDULED_JOBS) as ScheduledJobName[];

/** Error code stored on a job run and logged: a short token, never a message (column check). */
export const JOB_ERROR_CODE = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * Seconds from a run's end to the next one: the period plus up to 10 % jitter (at most 5 minutes),
 * so tasks and jobs do not all wake on the same second. `random` is in [0, 1).
 */
export function nextRunDelaySeconds(everyMs: number, random: number): number {
  const jitterMs =
    Math.min(everyMs * 0.1, 5 * MINUTE_MS) * Math.min(Math.max(random, 0), 0.999_999);
  return Math.max(1, Math.round((everyMs + jitterMs) / 1000));
}

/** Seconds before a new job's first run: spread over its first period, at most 5 minutes. */
export function firstRunDelaySeconds(everyMs: number, random: number): number {
  const spanMs = Math.min(everyMs, 5 * MINUTE_MS);
  return Math.floor((spanMs * Math.min(Math.max(random, 0), 0.999_999)) / 1000);
}
