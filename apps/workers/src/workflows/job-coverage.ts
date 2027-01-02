/**
 * T-703 AC 3: every exported `run*`, `flush*` or `poll*` function in apps/workers is either the body
 * of a scheduled job (SCHEDULED_JOBS) or listed here with why it is not scheduled and the item that
 * owns it. `job-coverage.test.ts` scans the sources, so a new periodic function cannot be left
 * with nothing calling it (audit finding F-03).
 */
import type { ScheduledJobName } from '@autopilot/contracts';

/** Function name → the scheduled job that runs it. */
export const SCHEDULED_FUNCTIONS: Readonly<Record<string, ScheduledJobName>> = Object.freeze({
  scheduleDueDeletions: 'privacy.deletion_scheduler',
  runRetentionPurge: 'privacy.retention_purge',
  runBreakglassReviews: 'privacy.breakglass_review',
  runAudioSweep: 'privacy.audio_sweep',
  runFilesSweep: 'privacy.files_sweep',
  runGuestSweep: 'privacy.guest_sweep',
  pollEventsOnce: 'notify.ses_events',
  runOptOutCheck: 'privacy.ai_optout_check',
  runClosedJobSweep: 'discovery.closed_job_sweep',
  runJobArchive: 'discovery.archive_jobs',
  runDraftedRecovery: 'applications.drafted_recovery',
  runIntentSeed: 'intents.seed_catalog',
  runTitleSeed: 'titles.seed_catalog',
  runTermsWatch: 'terms.watch',
  runCardStats: 'visibility.card_stats',
  runSavedSearchMatch: 'saved_search.match',
  runSavedSearchNotify: 'saved_search.notify',
  runVisibilityExpire: 'visibility.expire',
  runEventOfferSweep: 'events.offer_sweep',
  runHealthPass: 'discovery.registry_health',
  runCommonCrawlFinder: 'source_finder.common_crawl',
  runHomepageFinder: 'source_finder.homepage',
  runPostingLinkFinder: 'source_finder.posting_link',
  runSourceChecker: 'source_finder.check',
  runWeeklyReport: 'source_finder.weekly_report',
  runRulesPass: 'discovery.rules',
  runEnrichPass: 'discovery.enrich',
  runEnrichBatch: 'discovery.enrich_batch',
  runEmbedJobsPass: 'discovery.embed_jobs',
  runDedupePass: 'discovery.dedupe',
  runScamPass: 'discovery.scam_score',
  runSearchReconcile: 'job_search.reconcile',
  runMatchFanout: 'match.fanout',
  runOpsSnapshot: 'ops.metrics_snapshot',
  runCrawlMeasures: 'crawl.measures',
  runRouteHealth: 'send.route_health',
  runExtensionSweep: 'send.extension_sweep',
  runFillHealth: 'send.fill_health',
  runAuditExport: 'audit.export',
  runAuditExportReconcile: 'audit.export_reconcile',
  pollGmail: 'inbox.gmail_poll',
  reconcileBilling: 'billing.reconcile',
  reportMeterUsage: 'billing.meter_report',
});

export interface Unscheduled {
  readonly reason: string;
  readonly owner: string;
}

/** Function name → why no schedule runs it. */
export const UNSCHEDULED_FUNCTIONS: Readonly<Record<string, Unscheduled>> = Object.freeze({
  runBootstrap: {
    reason:
      'the operator command pnpm ops:bootstrap-jobs, run by hand for the first load of the job database',
    owner: 'T-834',
  },
  runSavedSearchBoards: {
    reason:
      'called by the saved_search.match job right after runSavedSearchMatch, so the two share one schedule',
    owner: 'T-963',
  },
  runVisibilityReminders: {
    reason:
      'called by the visibility.expire job right after runVisibilityExpire, so the two share one schedule',
    owner: 'T-975',
  },
  runEventReminders: {
    reason:
      'called by the events.offer_sweep job right after runEventOfferSweep, so the two share one schedule',
    owner: 'T-837',
  },
  runDiscovery: {
    reason:
      'one claim-refresh-write tick, kept for tests and one-off backfills; the crawl role runs lanes',
    owner: 'T-950',
  },
  runLanes: {
    reason:
      "the crawl role's lane loops, started by the process (no schedule, one leased board at a time)",
    owner: 'T-950',
  },
  runDrainLoop: { reason: 'the outbox drain loop itself, started by startWorker', owner: 'T-711' },
  runWorkerProcess: { reason: 'the process entry point', owner: 'T-701' },
  runVerifierTick: {
    reason:
      'the employer verification tick connects as its own database login (autopilot_verifier_login), so it needs a verifier worker role and service before any schedule can run it (T-966 part 2b)',
    owner: 'T-966',
  },
  runRetiredBoardClose: {
    reason: 'a step of the crawl.measures job, run after the measures pass',
    owner: 'T-828',
  },
  runListingTick: {
    reason:
      'the listing tick connects as its own database login (autopilot_listing_login), so it runs as a loop of the employer worker service, not of a role the scheduler knows; that service comes with the T-968 worker wiring',
    owner: 'T-968',
  },
  runRoleBackfill: {
    reason: 'runs in the discovery.dedupe task, after the pass and under its per-root locks',
    owner: 'T-961',
  },
  runSwitchCommand: { reason: 'ops CLI (pnpm ops:switch), run by a person', owner: 'CO-8' },
  runCompanyPages: {
    reason: "a loop of the crawl role's lane run (companyPagesLoop), not a job of its own",
    owner: 'T-951',
  },
  runBoardConfirmation: {
    reason:
      "a step of the crawl role's company pages loop (companyPagesLoop), not a job of its own",
    owner: 'T-894',
  },
  runDirectorySeed: {
    reason:
      'ops CLI (pnpm ops:seed-directory <file>), run by a person; the import is a one-time file',
    owner: 'T-951',
  },
  runRevokeCommand: { reason: 'ops CLI (pnpm ops:revoke), run by a person', owner: 'CO-8' },
  runSandboxRaw: { reason: 'resume sandbox child process, per import', owner: 'T-203' },
  runLocalSandbox: { reason: 'resume sandbox, called by the import workflow', owner: 'T-203' },
  runAgentRequest: { reason: 'outbox handler body (workflow.agent_run)', owner: 'T-604' },
  runAutoAttempt: { reason: 'Auto runner task body, one per attempt', owner: 'T-409' },
  runnerPollDelaysMs: { reason: 'a delay table, not a job', owner: 'T-409' },
  runEnrichUntilIdle: { reason: 'drain helper for tests and one-off backfills', owner: 'T-306' },
  runEmbedFactsPass: {
    reason: 'per user, run from the match workflow when facts change; not cross-user',
    owner: 'T-705',
  },
  runHooks: { reason: 'account deletion workflow step', owner: 'T-210' },
  runAccountDeletion: { reason: 'account deletion workflow body', owner: 'T-210' },
  runExport: { reason: 'data export workflow body', owner: 'T-210' },
  runVoicePath: { reason: 'practice workflow step', owner: 'T-602' },
  pollDelaysMs: { reason: 'a delay table, not a job', owner: 'T-602' },
  flushDeferred: {
    reason: 'per user; needs a cross-user lister of deferred notifications with the real senders',
    owner: 'T-717',
  },
  runFilesScan: {
    reason: 'per-upload malware scan, run by the files.scan outbox workflow, not on a schedule',
    owner: 'T-716',
  },
  pollSignatureAge: {
    reason: 'a gauge read every minute by a timer in each general task, not a job with a lease',
    owner: 'T-718',
  },
  sendDigest: {
    reason: 'per user; needs a cross-user digest lister with the real senders',
    owner: 'T-717',
  },
});
