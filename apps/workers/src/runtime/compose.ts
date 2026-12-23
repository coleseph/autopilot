/**
 * Worker composition (T-408 follow-up, ADR-0026). One function turns the services a process has
 * into its outbox handler map; `startWorker` then keeps only the role's topics. Every outbox
 * topic is either handled here or listed in `UNCONSUMED_TOPICS` with the item that will consume
 * it, and a test pins that, so a new topic cannot silently stay pending in production.
 */
import { filesScanHandler, type FilesScanInput } from '../files/workflow.js';
import type { OutboxTopic } from '@autopilot/contracts';
import type { z } from 'zod';
import type { DataAccess } from '@autopilot/db';
import type { GmailWorker } from '@autopilot/inbox';
import { autoAttemptHandler, type AutoAttemptInput } from '../auto-runner/index.js';
import { agentRunHandler, type AgentRunInput } from '../agents/workflow.js';
import { prepareAnswersHandler, type PrepareAnswersInput } from '../answers/workflow.js';
import { billingSyncHandler, type BillingSyncInput } from '../billing/index.js';
import { prepPackHandler, type PrepPackInput } from '../coach/workflow.js';
import {
  reviewBreakglassSession,
  runBreakglassReviews,
  type PgauditSource,
  type ReviewBroker,
  type ScheduleSummary,
} from '../breakglass/index.js';
import { gmailHandlers } from '../gmail/index.js';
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
import { runClosedJobSweep } from '../discovery/closed-jobs.js';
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
  resumeImportHandler,
  resumeImportPurgeHandler,
  type ResumeImportInput,
  type ResumeImportPurgeInput,
} from '../resume/index.js';
import type { WorkflowDefinition } from '../workflows/define.js';
import { runFilesSweep } from '../files/sweep.js';
import type { QuarantineStore } from '../files/quarantine-store.js';
import type { ScheduledJobs } from '../workflows/scheduled.js';
import {
  forwardNeedsYouResolution,
  startsWorkflow,
  type OutboxHandlers,
} from '../workflows/dispatcher.js';
import type { GhostTimerInput as GhostTimerSchema } from '../workflows/ghost.js';

type GhostTimerInput = z.infer<typeof GhostTimerSchema>;

/** Topics with no consumer yet, each with the item that adds one. */
export const UNCONSUMED_TOPICS: Readonly<Partial<Record<OutboxTopic, string>>> = Object.freeze({
  'workflow.draft': 'T-409: the drafting workflow (tailor, cover, answers) for queued applications',
  'workflow.submit':
    'T-409: composed once the ECS runner launcher and autoAvailable exist (Auto is off until then)',
  'application.approved': 'T-732: the phone handoff reminder for approved One-tap applications',
});

type Def<I> = WorkflowDefinition<I>;

/** What a worker process has. Anything left out leaves its topics unhandled in that process. */
export interface WorkerWiring {
  readonly data: DataAccess;
  readonly workflows?: {
    readonly resumeImport?: Def<ResumeImportInput>;
    /** Always with resumeImport: drops staged import text after 24 hours. */
    readonly resumeImportPurge?: Def<ResumeImportPurgeInput>;
    readonly matchProfile?: Def<MatchProfileInput>;
    readonly prepareAnswers?: Def<PrepareAnswersInput>;
    readonly agentRun?: Def<AgentRunInput>;
    readonly prepPack?: Def<PrepPackInput>;
    readonly practice?: Def<PracticeInput>;
    readonly filesScan?: Def<FilesScanInput>;
    readonly autoAttempt?: Def<AutoAttemptInput>;
    readonly ghostTimer?: Def<GhostTimerInput>;
    readonly billingSync?: Def<BillingSyncInput>;
    readonly dataExport?: Def<DataExportInput>;
    readonly exportDownloadCleanup?: Def<ExportDownloadCleanupInput>;
    readonly accountDeletion?: Def<AccountDeletionInput>;
  };
  /** Turns on the daily retention purge (T-210). Only the privacy service may set it (CO-13). */
  readonly retentionPurge?: boolean;
  /** Turns on the closed-job sweep (T-706): applications on a closed job go to needs_you. General service only. */
  readonly closedJobSweep?: boolean;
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
  readonly gmail?: GmailWorker;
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
    ...(wf.resumeImport ? { 'workflow.resume_import': resumeImportHandler(wf.resumeImport) } : {}),
    ...(wf.resumeImportPurge
      ? { 'workflow.resume_import_purge': resumeImportPurgeHandler(wf.resumeImportPurge) }
      : {}),
    ...(wf.matchProfile ? { 'workflow.match_profile': matchProfileHandler(wf.matchProfile) } : {}),
    ...(wf.prepareAnswers
      ? { 'workflow.prepare_answers': prepareAnswersHandler(wf.prepareAnswers) }
      : {}),
    ...(wf.agentRun ? { 'workflow.agent_run': agentRunHandler(wf.agentRun) } : {}),
    ...(wf.prepPack ? { 'workflow.prep_pack': prepPackHandler(wf.prepPack) } : {}),
    ...(wf.practice ? { 'workflow.practice': practiceHandler(wf.practice) } : {}),
    ...(wf.filesScan ? { 'files.scan': filesScanHandler(wf.filesScan) } : {}),
    ...(wf.autoAttempt ? { 'workflow.submit': autoAttemptHandler(wf.autoAttempt) } : {}),
    ...(wf.ghostTimer ? { 'workflow.ghost_timer': ghostTimerHandler(wf.ghostTimer) } : {}),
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
 * Every scheduled job this process can run (CO-13). Pass through `jobsForRole` before running:
 * all but `discovery.closed_job_sweep` belong to the privacy role, so the general service refuses
 * the rest at boot.
 */
export function workerScheduledJobs(w: WorkerWiring): ScheduledJobs {
  const deletion = w.workflows?.accountDeletion;
  const audio = w.practiceAudio;
  const breakglass = w.breakglassReview;
  const filesSweep = w.filesSweep;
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
    ...(filesSweep
      ? {
          'privacy.files_sweep': {
            run: async () => {
              await runFilesSweep({ data: w.data, store: filesSweep.store });
            },
          },
        }
      : {}),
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
