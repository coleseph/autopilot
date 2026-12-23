/**
 * Worker roles (T-510 G11, ADR-0026). One `apps/workers` image runs as two ECS services:
 *
 * - `general`: everything that parses hostile input (email, crawled pages, ATS forms). Its task
 *   role holds no data-key statement, so it can never unwrap a user's DEK.
 * - `privacy`: data export, export-download cleanup, account deletion and every scheduled job
 *   (`SCHEDULED_JOB_ROLES`, CO-13). Its task role (`PrivacyWorkers`) is the only worker role with
 *   `EnvelopeKeysUnwrapOnly`.
 *
 * `drainOutboxOnce` claims only the topics it has handlers for, so the handler map is the topic
 * allow-list. `handlersForRole` refuses a map that strays outside the role, and each role uses its
 * own DBOS executor id so neither service recovers the other's workflows.
 */
import type { OutboxTopic } from '@autopilot/contracts';
import { z } from 'zod';
import type { OutboxHandlers } from './dispatcher.js';

export const WorkerRole = z.enum(['general', 'privacy']);
export type WorkerRole = z.infer<typeof WorkerRole>;

/** Outbox topics only the privacy service may claim. */
export const PRIVACY_TOPICS = [
  'workflow.export',
  'workflow.export_download_cleanup',
] as const satisfies readonly OutboxTopic[];

/** Workflow name prefixes only the privacy service may register (account deletion, exports). */
export const PRIVACY_WORKFLOW_PREFIXES = ['account.deletion', 'privacy.'] as const;

const isPrivacyTopic = (topic: string): boolean =>
  (PRIVACY_TOPICS as readonly string[]).includes(topic);

export class WorkerRoleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerRoleError';
  }
}

/**
 * Reads `WORKER_ROLE`. There is no default: a task started without it fails at boot rather than
 * guessing which topics to drain (default deny).
 */
export function workerRoleFromEnv(env: Readonly<Record<string, string | undefined>>): WorkerRole {
  const parsed = WorkerRole.safeParse(env['WORKER_ROLE']);
  if (!parsed.success) throw new WorkerRoleError('WORKER_ROLE must be "general" or "privacy"');
  return parsed.data;
}

/** True when `role` may claim `topic`. */
export function topicAllowed(role: WorkerRole, topic: OutboxTopic): boolean {
  return role === 'privacy' ? isPrivacyTopic(topic) : !isPrivacyTopic(topic);
}

/** True when `role` may register the workflow called `name`. */
export function workflowAllowed(role: WorkerRole, name: string): boolean {
  const privacy = PRIVACY_WORKFLOW_PREFIXES.some((p) => name === p || name.startsWith(p));
  return role === 'privacy' ? privacy : !privacy;
}

/**
 * Returns `handlers` unchanged when every topic belongs to `role`; throws otherwise. Pass the
 * result to `drainOutboxOnce`, which claims exactly these topics.
 */
export function handlersForRole(role: WorkerRole, handlers: OutboxHandlers): OutboxHandlers {
  const stray = (Object.keys(handlers) as OutboxTopic[]).filter((t) => !topicAllowed(role, t));
  if (stray.length > 0)
    throw new WorkerRoleError(`topics not allowed for the ${role} role: ${stray.join(', ')}`);
  if (Object.keys(handlers).length === 0)
    throw new WorkerRoleError(`no outbox handlers for the ${role} role`);
  return handlers;
}

/** DBOS executor id for a role, so a service recovers only workflows it registered. */
export const executorIdFor = (role: WorkerRole): string => `autopilot-workers-${role}`;

/**
 * Scheduled jobs and the one role allowed to run each (launch gate CO-13). Every job here touches
 * user data in bulk (deletes rows, erases objects, or notifies users about access), so they run in
 * the privacy service and not in the service that parses hostile input. The one exception is
 * `discovery.closed_job_sweep`, which only moves applications through the state machine and so runs
 * in the general service, keeping the privacy role narrow (CO-13, ADR-0024). A name not listed
 * here is refused by both roles (default deny); a new job must be added here first.
 */
export const SCHEDULED_JOB_ROLES = Object.freeze({
  /** T-210: starts `account.deletion` for each request whose grace period has ended. */
  'privacy.deletion_scheduler': 'privacy',
  /** T-210: age-based retention purge under the `retention_purge` scope. */
  'privacy.retention_purge': 'privacy',
  /** T-512 (CO-15): reviews each issued break-glass request's pgaudit lines. Wired by its item. */
  'privacy.breakglass_review': 'privacy',
  /** T-602 (CO-14): every 15 min, deletes every version of practice audio past retention. */
  'privacy.audio_sweep': 'privacy',
  /** T-716 (AC 4): hourly, removes pending uploads older than 24 h with every quarantine version. */
  'privacy.files_sweep': 'privacy',
  /** T-602 (AC 5): daily, records whether the AWS AI services opt-out policy is in effect. */
  'privacy.ai_optout_check': 'privacy',
  /**
   * T-706: every 15 min, moves applications on a closed job to needs_you (`job_closed`). Not a
   * privacy job: it holds no data key and deletes nothing, so it stays out of the narrow privacy
   * role and runs in the general service.
   */
  'discovery.closed_job_sweep': 'general',
  /**
   * T-717: drains the SES bounce and complaint queue into the email suppression list. It sits with
   * the sender (the general service), holds no data key and deletes nothing.
   */
  'notify.ses_events': 'general',
} as const satisfies Record<string, WorkerRole>);
export type ScheduledJobName = keyof typeof SCHEDULED_JOB_ROLES;

/** True when `role` may run the scheduled job called `name`. Unknown names are never allowed. */
export function jobAllowed(role: WorkerRole, name: string): name is ScheduledJobName {
  return Object.hasOwn(SCHEDULED_JOB_ROLES, name)
    ? SCHEDULED_JOB_ROLES[name as ScheduledJobName] === role
    : false;
}

/**
 * Returns `jobs` unchanged when every job belongs to `role`; throws otherwise, so a composition
 * that hands the general service a privacy job stops the boot. An empty map is fine: the general
 * service has no scheduled jobs today.
 */
export function jobsForRole<J extends Readonly<Record<string, unknown>>>(
  role: WorkerRole,
  jobs: J,
): J {
  const stray = Object.keys(jobs).filter((name) => !jobAllowed(role, name));
  if (stray.length > 0)
    throw new WorkerRoleError(
      `scheduled jobs not allowed for the ${role} role: ${stray.join(', ')}`,
    );
  return jobs;
}
