/**
 * Worker composition (T-408 follow-up, ADR-0026). One function turns the services a process has
 * into its outbox handler map; `startWorker` then keeps only the role's topics. Every outbox
 * topic is either handled here or listed in `UNCONSUMED_TOPICS` with the item that will consume
 * it, and a test pins that, so a new topic cannot silently stay pending in production.
 */
import { sendApprovalWithdrawnHandler } from '../send-approval/withdrawn.js';
import { sendRouteClosedHandler } from '../send/route-closed.js';
import { SCHEDULED_JOBS, type OutboxTopic, type ScheduledJobName } from '@autopilot/contracts';
import { filesScanHandler, type FilesScanInput } from '../files/workflow.js';
import type { z } from 'zod';
import type { DataAccess } from '@autopilot/db';
import type { GmailWorker } from '@autopilot/inbox';
import type { ConnectorRegistry, DiscoveryRuntime, Fetcher } from '@autopilot/sources';
import { autoAttemptHandler, type AutoAttemptInput } from '../auto-runner/index.js';
import { agentRunHandler, type AgentRunInput } from '../agents/workflow.js';
import { prepareAnswersHandler, type PrepareAnswersInput } from '../answers/workflow.js';
import { draftDeadHook } from '../draft/dead.js';
import { draftWorkflowHandler, type DraftWorkflowInput } from '../draft/workflow.js';
import {
  billingSyncHandler,
  reconcileBilling,
  reportMeterUsage,
  type BillingSyncInput,
  type MeterReportDeps,
  type ReconcileDeps,
} from '../billing/index.js';
import { introAnswerHandler, prepPackHandler, type IntroAnswerInput } from '../coach/workflow.js';
import { type PrepPackInput } from '../coach/workflow.js';
import {
  reviewBreakglassSession,
  runBreakglassReviews,
  type PgauditSource,
  type ReviewBroker,
  type ScheduleSummary,
} from '../breakglass/index.js';
import {
  runDedupePass,
  runRoleBackfill,
  runScamPass,
  runSearchReconcile,
} from '../dedupe/index.js';
import { runMatchFanout, type MatchFanoutDeps, type MatchFanoutSummary } from '../match/fanout.js';
import { runAuditExport, runAuditExportReconcile, type AuditExportDeps } from '../audit/export.js';
import {
  runCrawlMeasures,
  runRetiredBoardClose,
  type CrawlMeasuresDeps,
} from '../crawl/measures.js';
import { runOpsSnapshot, type OpsSnapshotDeps } from '../ops/snapshot.js';
import { runExtensionSweep, type ExtensionSweepDeps } from '../send/extension-sweep.js';
import { runFillHealth, type FillHealthDeps } from '../send/fill-health.js';
import { runRouteHealth, type RouteHealthDeps } from '../send/route-health.js';
import { runEmbedJobsPass, type EmbedDeps } from '../embed/index.js';
import {
  runEnrichBatch,
  runEnrichPass,
  runRulesPass,
  type EnrichBatchDeps,
  type EnrichDeps,
} from '../enrich/index.js';
import { gmailHandlers, pollGmail } from '../gmail/index.js';
import { runHealthPass, searchMovedBoards } from '../registry/index.js';
import { matchProfileHandler, type MatchProfileInput } from '../match/index.js';
import {
  notifyHandlers,
  pollEventsOnce,
  type EventDeps,
  type NotifyDeps,
  type QueueLike,
} from '../notify/index.js';
import {
  privacyExportHandlers,
  scheduleDueDeletions,
  type AccountDeletionInput,
  type DataExportInput,
  type ExportDownloadCleanupInput,
} from '../privacy/index.js';
import { runClosedJobSweep, runJobArchive } from '../discovery/index.js';
import type { Logger } from '@autopilot/observability';
import { runIntentSeed } from '../intents/seed.js';
import { runTitleSeed } from '../titles/seed.js';
import { runTermsWatch } from '../terms-watch/run.js';
import { runSavedSearchBoards, runSavedSearchMatch } from '../saved-search/match.js';
import { runSavedSearchNotify } from '../saved-search/notify.js';
import { runEventOfferSweep } from '../events/offer-sweep.js';
import { runEventReminders } from '../events/reminders.js';
import { runVisibilityExpire } from '../visibility/expire.js';
import { runVisibilityReminders } from '../visibility/remind.js';
import { runCardStats } from '../visibility/stats.js';
import { runRetentionPurge } from '../retention/index.js';
import {
  practiceHandler,
  runAudioSweep,
  runOptOutCheck,
  type AudioStore,
  type OptOutCheckDeps,
  type PracticeInput,
} from '../practice/index.js';
import {
  experienceNotePurgeHandler,
  experienceNoteReadHandler,
  type NotePurgeInput,
  type NoteReadInput,
} from '../experience-notes/index.js';
import {
  resumeImportHandler,
  resumeImportPurgeHandler,
  type ResumeImportInput,
  type ResumeImportPurgeInput,
} from '../resume/index.js';
import type { WorkflowDefinition } from '../workflows/define.js';
import { runDraftedRecovery } from '../draft/recovery.js';
import { runFilesSweep } from '../files/sweep.js';
import { runGuestSweep } from '../privacy/guest-sweep.js';
import {
  employerStageHandler,
  inAppDeliveryHandler,
  runSharedCopySweep,
  type InAppDeliveryInput,
  type SharedFiles,
} from '../in-app/index.js';
import type { GuestFiles } from '../privacy/object-eraser.js';
import type { QuarantineStore } from '../files/quarantine-store.js';
import type { ScheduledJobs } from '../workflows/scheduled.js';
import { sourceFinderJobs } from '../source-finder/jobs.js';
import {
  forwardNeedsYouResolution,
  startsWorkflow,
  type OutboxDeadHooks,
  type OutboxHandlers,
} from '../workflows/dispatcher.js';
import type { GhostTimerInput as GhostTimerSchema } from '../workflows/ghost.js';
import type { ReadyReminderInput as ReadyReminderSchema } from '../workflows/ready-reminder.js';

type GhostTimerInput = z.infer<typeof GhostTimerSchema>;
type ReadyReminderInput = z.infer<typeof ReadyReminderSchema>;

/** Topics with no consumer yet, each with the item that adds one. */
export const UNCONSUMED_TOPICS: Readonly<Partial<Record<OutboxTopic, string>>> = Object.freeze({});

type Def<I> = WorkflowDefinition<I>;

/** What a worker process has. Anything left out leaves its topics unhandled in that process. */
/** T-953: the weekly terms watcher, when wired. */
function termsWatchJob(
  w: Pick<WorkerWiring, 'data' | 'termsWatch'>,
): Record<string, { run: (signal: AbortSignal) => Promise<void> }> {
  const tw = w.termsWatch;
  if (tw === undefined) return {};
  return {
    'terms.watch': {
      run: async (signal) => {
        await runTermsWatch({ data: w.data, fetcher: tw.fetcher, log: tw.log, signal });
      },
    },
  };
}

function savedSearchJob(w: Pick<WorkerWiring, 'data' | 'savedSearchMatch'>): ScheduledJobs {
  if (w.savedSearchMatch !== true) return {};
  return {
    'saved_search.match': {
      run: async (signal) => {
        await runSavedSearchMatch({ data: w.data }, { signal });
        await runSavedSearchBoards({ data: w.data }, { signal });
      },
    },
    'saved_search.notify': {
      run: async (signal) => {
        await runSavedSearchNotify({ data: w.data }, { signal });
      },
    },
  };
}

export interface WorkerWiring {
  readonly data: DataAccess;
  /**
   * The role's scheduled jobs this deployment turned off for missing config. The scheduler reports
   * them (`scheduler.disabled`, alarmed) instead of letting them go quiet.
   */
  readonly disabledJobs?: readonly ScheduledJobName[];
  /** T-728 D7, dev/test only: divides every scheduled period (SCHEDULE_SCALE). */
  readonly scheduleScale?: number;
  readonly workflows?: {
    /** T-741: read one described experience; with its purge, 24 hours after it was started. */
    readonly experienceNoteRead?: Def<NoteReadInput>;
    readonly experienceNotePurge?: Def<NotePurgeInput>;
    readonly resumeImport?: Def<ResumeImportInput>;
    /** Always with resumeImport: drops staged import text after 24 hours. */
    readonly resumeImportPurge?: Def<ResumeImportPurgeInput>;
    readonly matchProfile?: Def<MatchProfileInput>;
    /** T-704: queued applications through to review (or to the Auto hand-off). */
    readonly draft?: Def<DraftWorkflowInput>;
    readonly prepareAnswers?: Def<PrepareAnswersInput>;
    readonly agentRun?: Def<AgentRunInput>;
    readonly prepPack?: Def<PrepPackInput>;
    readonly introAnswer?: Def<IntroAnswerInput>;
    readonly practice?: Def<PracticeInput>;
    readonly filesScan?: Def<FilesScanInput>;
    readonly autoAttempt?: Def<AutoAttemptInput>;
    readonly ghostTimer?: Def<GhostTimerInput>;
    /** T-732 §6: the 2-hour "ready on your computer" check after a One-tap approval. */
    readonly readyReminder?: Def<ReadyReminderInput>;
    readonly billingSync?: Def<BillingSyncInput>;
    readonly dataExport?: Def<DataExportInput>;
    readonly exportDownloadCleanup?: Def<ExportDownloadCleanupInput>;
    /** T-969: automatic applications to employers inside the app. */
    readonly inAppDelivery?: Def<InAppDeliveryInput>;
    readonly accountDeletion?: Def<AccountDeletionInput>;
  };
  /** Turns on the daily retention purge (T-210). Only the privacy service may set it (CO-13). */
  readonly retentionPurge?: boolean;
  /** Turns on the closed-job sweep (T-706): applications on a closed job go to needs_you. General service only. */
  readonly closedJobSweep?: boolean;
  /** Turns on the recovery of applications left in `drafted` (T-956 part 6). General service only. */
  readonly draftedRecovery?: boolean;
  /** T-975: the 15-minute recount of shared candidate cards. General service only. */
  readonly cardStats?: boolean;
  /** T-963: match new jobs to saved searches (every 10 minutes). */
  readonly savedSearchMatch?: boolean;
  /** T-975 part 3: the every-minute sweep of expired candidate cards (general role). */
  readonly visibilityExpire?: boolean;
  /** Turns on the sweep of overdue event waitlist offers (T-837). */
  readonly eventOfferSweep?: boolean;
  /** Turns on the daily archive of closed jobs (T-827). */
  readonly jobArchive?: boolean;
  /** T-728: seeds the Question Intent Library (general role). */
  readonly intentSeed?: boolean;
  /** T-989: loads the curated job title list (general role). */
  readonly titleSeed?: Parameters<typeof runTitleSeed>[0];
  /** T-953: the weekly terms watcher (general role). The fetcher reaches the register's terms hosts only. */
  readonly termsWatch?: {
    readonly fetcher: Fetcher;
    readonly log: Pick<Logger, 'info' | 'warn'>;
  };
  /** Receives the ids of applications the closed-job sweep skipped (a persistent skip is a bug). */
  readonly onClosedJobSkipped?: (applicationIds: readonly string[]) => void;
  /**
   * Voice practice retention (T-602, CO-14): the audio sweeper every 15 minutes and the daily AI
   * opt-out check. Both write the system checks the voice_practice flag reads, so a privacy service
   * without these leaves voice off. Only the privacy service may set it (CO-13).
   */
  readonly practiceAudio?: {
    readonly store: AudioStore;
    readonly organizations: OptOutCheckDeps['organizations'];
  };
  /**
   * Abandoned upload sweep (T-716, AC 4): hourly, removes pending files older than 24 h with every
   * version of their quarantine object. Deletes user data, so only the privacy service sets it.
   */
  readonly filesSweep?: { readonly store: QuarantineStore };
  /** T-969: the stored files of copies employers received; with it their sweep runs. */
  readonly sharedFiles?: SharedFiles;
  /** T-863: the files of visitors without an account; with it the guest sweep runs. */
  readonly guestFiles?: GuestFiles;
  /** Turns on the hourly break-glass review (T-512, CO-15). Only the privacy service may set it. */
  readonly breakglassReview?: {
    readonly broker: ReviewBroker;
    readonly source: PgauditSource;
    /** Pages on-call; the production port puts a metric or an SNS message on the alarm topic. */
    readonly page: (message: string) => void;
    /** Called after every run, even an empty one: the heartbeat the missing-run alarm watches. */
    readonly onRun?: (summary: ScheduleSummary) => void;
  };
  readonly notify?: NotifyDeps;
  /** T-717: drains SES bounces and complaints into the suppression list. General service only. */
  readonly notifyEvents?: { readonly deps: EventDeps; readonly queue: QueueLike };
  /** Mailbox sync handlers and the poll (`inbox.gmail_poll`). Only the gmail role sets it (CO-18). */
  readonly gmail?: GmailWorker;
  /**
   * Board discovery (T-301, T-714): the board health pass (general role). The runtime must carry the
   * shared per-host budget (built in discovery/runtime.ts), so N tasks stay within one budget.
   */
  readonly discovery?: {
    readonly registry: ConnectorRegistry;
    readonly runtime: DiscoveryRuntime & {
      readonly shared: NonNullable<DiscoveryRuntime['shared']>;
    };
  };
  /** T-971: the source finders, on the crawl runtime's fetcher; absent unless SOURCE_FINDERS is on. */
  readonly sourceFinders?: {
    readonly fetcher: Fetcher;
    readonly registry: ConnectorRegistry;
    readonly log: Pick<Logger, 'info' | 'warn'>;
    readonly index?: boolean;
  };
  /**
   * T-950 §D2: the crawl's lane loops (crawl role only). Runs until the signal aborts and rejects
   * when a loop fails, so the process stops instead of idling half alive.
   */
  readonly crawl?: { readonly run: (signal: AbortSignal) => Promise<void> };
  /** Job enrichment through the gateway (T-306). */
  readonly enrich?: EnrichDeps;
  /** Backlog enrichment through the Message Batches API (T-713 part 3b); absent unless ENRICH_BATCH is on. */
  readonly enrichBatch?: EnrichBatchDeps;
  /** Job embeddings (T-308). */
  readonly embed?: EmbedDeps;
  /** Dedupe and freshness pass (T-307); database only. */
  readonly dedupe?: boolean;
  /** T-824: postings that broke a step on their own; the rest went on without them. */
  readonly onJobsSetAside?: (stage: 'rules' | 'roles', count: number, error: unknown) => void;
  /** T-961: called with the number of search rows the reconcile job had to repair. */
  readonly onSearchReconciled?: (fixed: number) => void;
  /**
   * Match fan-out (T-705): enqueues match runs for edited profiles and new jobs. Only with the
   * match workflow in the same role, so the rows it writes have a consumer.
   */
  readonly matchFanout?: MatchFanoutDeps & {
    readonly onSummary?: (summary: MatchFanoutSummary) => void;
  };
  /** Database gauges for the dashboard (T-718 D5); database only. */
  readonly opsSnapshot?: OpsSnapshotDeps;
  readonly crawlMeasures?: CrawlMeasuresDeps;
  /** T-959 part 2: the daily send route health measure. */
  readonly routeHealth?: RouteHealthDeps;
  readonly extensionSweep?: ExtensionSweepDeps;
  /** T-754 D16: the monitor that closes a fill switch; never opens one. */
  readonly fillHealth?: FillHealthDeps;
  /** Copy of the audit trail to the Object Lock store (CO-20); present only with the bucket and key. */
  readonly auditExport?: AuditExportDeps;
  /** Nightly Stripe reconcile and the hourly meter report (T-508). */
  readonly billingJobs?: {
    readonly reconcile: ReconcileDeps;
    readonly meter: MeterReportDeps;
  };
}

const ghostTimerHandler = (workflow: Def<GhostTimerInput>) =>
  startsWorkflow('workflow.ghost_timer', workflow, (p) => ({
    applicationId: p.applicationId,
    userId: p.userId,
    days: p.days,
  }));

/** Every handler this process can serve. Pass through `handlersForRole` before draining. */
export function workerOutboxHandlers(w: WorkerWiring): OutboxHandlers {
  const wf = w.workflows ?? {};
  return {
    'workflow.needs_you_resolved': forwardNeedsYouResolution(w.data),
    ...(wf.experienceNoteRead
      ? { 'workflow.experience_note_read': experienceNoteReadHandler(wf.experienceNoteRead) }
      : {}),
    ...(wf.experienceNotePurge
      ? { 'workflow.experience_note_purge': experienceNotePurgeHandler(wf.experienceNotePurge) }
      : {}),
    ...(wf.resumeImport ? { 'workflow.resume_import': resumeImportHandler(wf.resumeImport) } : {}),
    ...(wf.resumeImportPurge
      ? { 'workflow.resume_import_purge': resumeImportPurgeHandler(wf.resumeImportPurge) }
      : {}),
    ...(wf.matchProfile ? { 'workflow.match_profile': matchProfileHandler(wf.matchProfile) } : {}),
    ...(wf.draft ? { 'workflow.draft': draftWorkflowHandler(wf.draft) } : {}),
    ...(wf.prepareAnswers
      ? { 'workflow.prepare_answers': prepareAnswersHandler(wf.prepareAnswers) }
      : {}),
    ...(wf.agentRun ? { 'workflow.agent_run': agentRunHandler(wf.agentRun) } : {}),
    ...(wf.prepPack ? { 'workflow.prep_pack': prepPackHandler(wf.prepPack) } : {}),
    ...(wf.introAnswer ? { 'workflow.intro_answer': introAnswerHandler(wf.introAnswer) } : {}),
    ...(wf.practice ? { 'workflow.practice': practiceHandler(wf.practice) } : {}),
    ...(wf.filesScan ? { 'files.scan': filesScanHandler(wf.filesScan) } : {}),
    ...(wf.autoAttempt ? { 'workflow.submit': autoAttemptHandler(wf.autoAttempt) } : {}),
    ...(wf.inAppDelivery
      ? { 'workflow.deliver_in_app': inAppDeliveryHandler(wf.inAppDelivery) }
      : {}),
    ...(wf.ghostTimer ? { 'workflow.ghost_timer': ghostTimerHandler(wf.ghostTimer) } : {}),
    ...(wf.readyReminder
      ? {
          'application.approved': startsWorkflow('application.approved', wf.readyReminder, (p) => ({
            applicationId: p.applicationId,
            userId: p.userId,
          })),
        }
      : {}),
    'send_approval.withdrawn': sendApprovalWithdrawnHandler(w.data),
    'send_route.closed': sendRouteClosedHandler(w.data),
    'employer_stage.changed': employerStageHandler(w.data),
    ...(wf.billingSync ? { 'billing.sync': billingSyncHandler(wf.billingSync) } : {}),
    ...(wf.dataExport && wf.exportDownloadCleanup
      ? privacyExportHandlers({
          export: wf.dataExport,
          downloadCleanup: wf.exportDownloadCleanup,
        })
      : {}),
    ...(w.notify ? notifyHandlers(w.notify) : {}),
    ...(w.gmail ? gmailHandlers(w.gmail) : {}),
  };
}

/**
 * T-810: what a dead row of each topic does beyond the `outbox.dead` log and its alarm. Every topic
 * chooses, and a test pins the map, so a new topic cannot stay silent by default.
 * - `raise_needs_you`: the application waits on that row, so a dead row tells the user (dead hook).
 * - `alarm_only`: ops sees the alarm and requeues through the admin console. For most topics
 *   nothing waits on the row. `workflow.prepare_answers` is the exception since T-956: a `drafted`
 *   application (after the person's answer, or on the day after a daily-limit wait) waits on it,
 *   so a dead row there must be requeued by ops; the alarm is the only signal.
 */
export const OUTBOX_DEAD_POLICY: Readonly<Record<OutboxTopic, 'raise_needs_you' | 'alarm_only'>> =
  Object.freeze({
    'workflow.draft': 'raise_needs_you',
    'workflow.submit': 'alarm_only',
    'workflow.deliver_in_app': 'alarm_only',
    'workflow.prepare_answers': 'alarm_only',
    'workflow.agent_run': 'alarm_only',
    'workflow.ghost_timer': 'alarm_only',
    'files.scan': 'alarm_only',
    'workflow.practice': 'alarm_only',
    'workflow.experience_note_read': 'alarm_only',
    'workflow.experience_note_purge': 'alarm_only',
    'workflow.resume_import': 'alarm_only',
    'workflow.resume_import_purge': 'alarm_only',
    'workflow.needs_you_resolved': 'alarm_only',
    'workflow.export': 'alarm_only',
    'workflow.export_download_cleanup': 'alarm_only',
    'workflow.match_profile': 'alarm_only',
    'workflow.prep_pack': 'alarm_only',
    'workflow.intro_answer': 'alarm_only',
    'application.approved': 'alarm_only',
    'notify.needs_you': 'alarm_only',
    'notify.export_ready': 'alarm_only',
    'notify.ready_on_computer': 'alarm_only',
    'notify.new_matches': 'alarm_only',
    'notify.new_sign_in': 'alarm_only',
    'notify.new_phone': 'alarm_only',
    'notify.send_route_paused': 'alarm_only',
    'notify.visibility_ending': 'alarm_only',
    'notify.employer_unverified': 'alarm_only',
    'notify.event_reminder': 'alarm_only',
    'notify.new_sign_in_summary': 'alarm_only',
    'notify.billing_blocked': 'alarm_only',
    'notify.status_change': 'alarm_only',
    'gmail.sync': 'alarm_only',
    'gmail.disconnect': 'alarm_only',
    'gmail.undo': 'alarm_only',
    'billing.sync': 'alarm_only',
    'send_approval.withdrawn': 'alarm_only',
    'send_route.closed': 'alarm_only',
    'employer_stage.changed': 'alarm_only',
  });

/** The dead hooks for the topics whose policy is `raise_needs_you` and whose handler is wired. */
export function workerOutboxDeadHooks(w: WorkerWiring): OutboxDeadHooks {
  return w.workflows?.draft ? { 'workflow.draft': draftDeadHook(w.data) } : {};
}

/**
 * Every scheduled job this process can run (CO-13). Pass through `jobsForRole` before running:
 * each job's role comes from SCHEDULED_JOBS, and a service refuses the other role's jobs at boot.
 */
export function workerScheduledJobs(w: WorkerWiring): ScheduledJobs {
  const deletion = w.workflows?.accountDeletion;
  const audio = w.practiceAudio;
  const breakglass = w.breakglassReview;
  const filesSweep = w.filesSweep;
  const guestFiles = w.guestFiles;
  const sharedFiles = w.sharedFiles;
  return {
    ...(deletion
      ? {
          'privacy.deletion_scheduler': {
            run: () => scheduleDueDeletions(w.data, deletion),
          },
        }
      : {}),
    ...(w.retentionPurge === true
      ? { 'privacy.retention_purge': { run: () => runRetentionPurge(w.data) } }
      : {}),
    ...(w.closedJobSweep === true
      ? {
          'discovery.closed_job_sweep': {
            run: async () => {
              await runClosedJobSweep({
                data: w.data,
                ...(w.onClosedJobSkipped ? { onSkipped: w.onClosedJobSkipped } : {}),
              });
            },
          },
        }
      : {}),
    ...(w.jobArchive === true
      ? {
          'discovery.archive_jobs': {
            run: async () => {
              await runJobArchive({ data: w.data });
            },
          },
        }
      : {}),
    ...(w.draftedRecovery === true
      ? {
          'applications.drafted_recovery': {
            run: async () => {
              await runDraftedRecovery({ data: w.data });
            },
          },
        }
      : {}),
    ...(audio
      ? {
          'privacy.audio_sweep': {
            run: async () => {
              await runAudioSweep({ data: w.data, store: audio.store });
            },
          },
          'privacy.ai_optout_check': {
            run: async () => {
              await runOptOutCheck({ data: w.data, organizations: audio.organizations });
            },
          },
        }
      : {}),
    ...(w.notifyEvents
      ? {
          // Each run long-polls for up to 20 s, so the pause between runs only needs to be short.
          'notify.ses_events': {
            run: async () => {
              const { deps, queue } = w.notifyEvents as NonNullable<WorkerWiring['notifyEvents']>;
              await pollEventsOnce(deps, queue);
            },
          },
        }
      : {}),
    ...(w.intentSeed === true
      ? {
          'intents.seed_catalog': {
            run: async () => {
              await runIntentSeed({ data: w.data });
            },
          },
        }
      : {}),
    ...titleSeedJob(w),
    ...termsWatchJob(w),
    ...savedSearchJob(w),
    ...(w.cardStats === true
      ? {
          'visibility.card_stats': {
            run: async () => {
              await runCardStats({ data: w.data });
            },
          },
        }
      : {}),
    ...(w.visibilityExpire === true
      ? {
          'visibility.expire': {
            run: async () => {
              await runVisibilityExpire({ data: w.data });
              await runVisibilityReminders({ data: w.data });
            },
          },
        }
      : {}),
    ...(w.eventOfferSweep === true
      ? {
          'events.offer_sweep': {
            run: async () => {
              await runEventOfferSweep({ data: w.data });
              await runEventReminders({ data: w.data });
            },
          },
        }
      : {}),
    ...(filesSweep
      ? {
          'privacy.files_sweep': {
            run: async () => {
              await runFilesSweep({ data: w.data, store: filesSweep.store });
            },
          },
        }
      : {}),
    ...(guestFiles
      ? {
          'privacy.guest_sweep': {
            run: async () => {
              await runGuestSweep({ data: w.data, files: guestFiles });
            },
          },
        }
      : {}),
    ...(sharedFiles
      ? {
          'privacy.shared_copy_sweep': {
            run: async () => {
              await runSharedCopySweep({ data: w.data, files: sharedFiles });
            },
          },
        }
      : {}),
    ...generalScheduledJobs(w),
    ...(breakglass
      ? {
          'privacy.breakglass_review': {
            run: async () => {
              const summary = await runBreakglassReviews({
                broker: breakglass.broker,
                page: breakglass.page,
                review: (input) =>
                  reviewBreakglassSession(
                    { data: w.data, source: breakglass.source, page: breakglass.page },
                    input,
                  ),
              });
              breakglass.onRun?.(summary);
            },
          },
        }
      : {}),
  };
}

function titleSeedJob(w: WorkerWiring): ScheduledJobs {
  const { titleSeed } = w;
  if (titleSeed === undefined) return {};
  return {
    'titles.seed_catalog': {
      run: async () => {
        await runTitleSeed(titleSeed);
      },
    },
  };
}

/** Periodic work outside privacy (T-703 part 2): discovery, enrichment, billing, the Gmail poll. */
function generalScheduledJobs(w: WorkerWiring): ScheduledJobs {
  const { discovery, enrich, enrichBatch, embed, gmail, billingJobs } = w;
  return {
    ...(discovery
      ? {
          'discovery.registry_health': {
            run: async (signal) => {
              await runHealthPass(w.data, discovery.runtime.fetcher, 200, signal);
              // T-829 part 2: an employer that left a retired board may be on another system.
              await searchMovedBoards(w.data, discovery.registry, discovery.runtime, signal);
            },
          },
        }
      : {}),
    ...(w.sourceFinders ? sourceFinderJobs({ data: w.data, ...w.sourceFinders }) : {}),
    ...(enrich
      ? {
          // T-824: beside the model pass, not inside it, so a spent budget never holds it back.
          'discovery.rules': {
            run: async (signal) => {
              const s = await runRulesPass(w.data, { signal });
              if (s.setAside > 0) w.onJobsSetAside?.('rules', s.setAside, s.lastError);
            },
          },
          'discovery.enrich': {
            run: async (signal) => {
              await runEnrichPass(enrich, { signal });
            },
          },
        }
      : {}),
    ...(enrichBatch
      ? {
          'discovery.enrich_batch': {
            run: async (signal) => {
              await runEnrichBatch(enrichBatch, { signal });
            },
          },
        }
      : {}),
    ...(embed
      ? {
          'discovery.embed_jobs': {
            run: async (signal) => {
              await runEmbedJobsPass(embed, { signal });
            },
          },
        }
      : {}),
    ...(w.dedupe === true
      ? {
          'discovery.dedupe': {
            run: async (signal) => {
              const s = await runDedupePass(w.data, { signal });
              if (s.setAside > 0) w.onJobsSetAside?.('roles', s.setAside, s.lastError);
              // T-961: roles for what the pass cannot compare, once everything else has its own.
              if (s.drained) await runRoleBackfill(w.data);
            },
          },
          'discovery.scam_score': {
            run: async () => {
              await runScamPass(w.data);
            },
          },
          'job_search.reconcile': {
            run: async () => {
              const fixed = await runSearchReconcile(w.data);
              if (fixed > 0) w.onSearchReconciled?.(fixed);
            },
          },
        }
      : {}),
    ...(w.matchFanout
      ? {
          'match.fanout': {
            run: async (signal) => {
              const fanout = w.matchFanout as NonNullable<WorkerWiring['matchFanout']>;
              const summary = await runMatchFanout(fanout, { signal });
              fanout.onSummary?.(summary);
            },
          },
        }
      : {}),
    ...(w.crawlMeasures
      ? {
          'crawl.measures': {
            run: async () => {
              try {
                await runCrawlMeasures(w.crawlMeasures as CrawlMeasuresDeps);
              } finally {
                await runRetiredBoardClose(w.crawlMeasures as CrawlMeasuresDeps);
              }
            },
          },
        }
      : {}),
    ...(w.opsSnapshot
      ? {
          'ops.metrics_snapshot': {
            run: async () => {
              await runOpsSnapshot(w.opsSnapshot as OpsSnapshotDeps);
            },
          },
        }
      : {}),
    ...(w.routeHealth
      ? {
          'send.route_health': {
            run: async () => {
              await runRouteHealth(w.routeHealth as RouteHealthDeps);
            },
          },
        }
      : {}),
    ...(w.extensionSweep
      ? {
          'send.extension_sweep': {
            run: async () => {
              await runExtensionSweep(w.extensionSweep as ExtensionSweepDeps);
            },
          },
        }
      : {}),
    ...(w.fillHealth
      ? {
          'send.fill_health': {
            run: async () => {
              await runFillHealth(w.fillHealth as FillHealthDeps);
            },
          },
        }
      : {}),
    ...(w.auditExport
      ? {
          'audit.export': {
            run: async () => {
              await runAuditExport(w.auditExport as AuditExportDeps);
            },
          },
          'audit.export_reconcile': {
            run: async () => {
              await runAuditExportReconcile(w.auditExport as AuditExportDeps);
            },
          },
        }
      : {}),
    ...(gmail
      ? {
          'inbox.gmail_poll': {
            run: async () => {
              await pollGmail(gmail);
            },
          },
        }
      : {}),
    ...(billingJobs
      ? {
          'billing.reconcile': {
            run: async (signal) => {
              await reconcileBilling(billingJobs.reconcile, signal);
            },
          },
          'billing.meter_report': {
            run: async (signal) => {
              await reportMeterUsage(billingJobs.meter, signal);
            },
          },
        }
      : {}),
  };
}

/** The scheduled job names among a composition's `disabled` tags. */
export function disabledJobNames(tags: readonly string[]): ScheduledJobName[] {
  return tags.filter((t): t is ScheduledJobName => Object.hasOwn(SCHEDULED_JOBS, t));
}
