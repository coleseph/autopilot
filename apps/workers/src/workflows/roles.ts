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
import {
  SCHEDULED_JOB_NAMES,
  SCHEDULED_JOBS,
  type OutboxTopic,
  type ScheduledJobName,
} from '@autopilot/contracts';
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

/**
 * DBOS executor id for a role, so a service recovers only workflows it registered. With worker slots
 * (T-702) the id also names the slot: slot 0 keeps the role-wide id (workflows already pending under
 * it are recovered by whoever takes slot 0), the others add the number.
 */
export const executorIdFor = (role: WorkerRole, slot = 0): string =>
  slot === 0 ? `autopilot-workers-${role}` : `autopilot-workers-${role}-${String(slot)}`;

/**
 * Scheduled jobs and the one role allowed to run each (launch gate CO-13). Every job here touches
 * user data in bulk (deletes rows, erases objects, or notifies users about access), so they run in
 * the privacy service and not in the service that parses hostile input. The one exception is
 * `discovery.closed_job_sweep`, which only moves applications through the state machine and so runs
 * in the general service, keeping the privacy role narrow (CO-13, ADR-0024). A name not listed
 * here is refused by both roles (default deny). The list, cadences and timeouts live in
 * `SCHEDULED_JOBS` (@autopilot/contracts, T-703); a new job is added there first.
 */
export const SCHEDULED_JOB_ROLES: Readonly<Record<ScheduledJobName, WorkerRole>> = Object.freeze(
  Object.fromEntries(SCHEDULED_JOB_NAMES.map((n) => [n, SCHEDULED_JOBS[n].role])) as Record<
    ScheduledJobName,
    WorkerRole
  >,
);
export type { ScheduledJobName };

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
