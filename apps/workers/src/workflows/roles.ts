/**
 * Worker roles (T-510 G11, ADR-0026, CO-18, T-950). One `apps/workers` image runs as four ECS services:
 *
 * - `general`: everything that parses hostile input from the open web (crawled pages, ATS forms,
 *   resumes). Its task role holds no data-key statement and no credentials-key statement, so it can
 *   never unwrap a user's DEK or open a Gmail refresh token.
 * - `gmail`: mailbox sync, undo, disconnect and the poll (`GMAIL_TOPICS`, `inbox.gmail_poll`). Its
 *   task role (`GmailWorkers`) is the only one that opens Gmail refresh tokens in normal operation
 *   (CO-18, TM-INB-01), so a crawler, ATS or resume compromise does not reach them.
 * - `privacy`: data export, export-download cleanup, account deletion, sending an application to an
 *   employer inside the app (T-969) and the bulk scheduled jobs
 *   (`SCHEDULED_JOB_ROLES`, CO-13). Its task role (`PrivacyWorkers`) is the only worker role with
 *   `EnvelopeKeysUnwrapOnly`, and opens a Gmail token only to revoke the grant on account deletion.
 * - `crawl`: the board crawl's lane loops (T-950 §D2). It claims no outbox topic, registers no
 *   workflow and runs no scheduled job; it reads the open web and writes only the crawl's own tables,
 *   so, like `general`, its task role holds no data-key and no credentials-key statement.
 *
 * `drainOutboxOnce` claims only the topics it has handlers for, so the handler map is the topic
 * allow-list. `handlersForRole` refuses a map that strays outside the role, and each role uses its
 * own DBOS executor id so no service recovers another's workflows.
 */
import {
  SCHEDULED_JOB_NAMES,
  SCHEDULED_JOBS,
  type OutboxTopic,
  type ScheduledJobName,
} from '@autopilot/contracts';
import { z } from 'zod';
import type { OutboxHandlers } from './dispatcher.js';

export const WorkerRole = z.enum(['general', 'privacy', 'gmail', 'crawl']);
export type WorkerRole = z.infer<typeof WorkerRole>;

/** Outbox topics only the privacy service may claim. */
export const PRIVACY_TOPICS = [
  'workflow.export',
  'workflow.export_download_cleanup',
  // T-969: the send reads the person's own answers, so it needs their data key.
  'workflow.deliver_in_app',
] as const satisfies readonly OutboxTopic[];

/** Outbox topics only the gmail service may claim (CO-18): each one opens a refresh token. */
export const GMAIL_TOPICS = [
  'gmail.sync',
  'gmail.undo',
  'gmail.disconnect',
] as const satisfies readonly OutboxTopic[];

/** Workflow name prefixes only the privacy service may register (deletion, exports, in-app sends). */
export const PRIVACY_WORKFLOW_PREFIXES = ['account.deletion', 'privacy.', 'in_app.'] as const;

/** Workflow name prefixes only the gmail service may register (none are defined today). */
export const GMAIL_WORKFLOW_PREFIXES = ['gmail.', 'inbox.gmail'] as const;

const hasPrefix = (prefixes: readonly string[], name: string): boolean =>
  prefixes.some((p) => name === p || name.startsWith(p));

/** The one role that owns `topic`. Every topic belongs to exactly one role. */
export function topicRole(topic: string): WorkerRole {
  if ((PRIVACY_TOPICS as readonly string[]).includes(topic)) return 'privacy';
  if ((GMAIL_TOPICS as readonly string[]).includes(topic)) return 'gmail';
  return 'general';
}

/** The one role that may register the workflow called `name`. */
export function workflowRole(name: string): WorkerRole {
  if (hasPrefix(PRIVACY_WORKFLOW_PREFIXES, name)) return 'privacy';
  if (hasPrefix(GMAIL_WORKFLOW_PREFIXES, name)) return 'gmail';
  return 'general';
}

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
  if (!parsed.success)
    throw new WorkerRoleError('WORKER_ROLE must be "general", "privacy", "gmail" or "crawl"');
  return parsed.data;
}

/** True when `role` may claim `topic`. */
export function topicAllowed(role: WorkerRole, topic: OutboxTopic): boolean {
  return topicRole(topic) === role;
}

/** True when `role` may register the workflow called `name`. */
export function workflowAllowed(role: WorkerRole, name: string): boolean {
  return workflowRole(name) === role;
}

/**
 * Returns `handlers` unchanged when every topic belongs to `role`; throws otherwise. Pass the
 * result to `drainOutboxOnce`, which claims exactly these topics.
 */
export function handlersForRole(role: WorkerRole, handlers: OutboxHandlers): OutboxHandlers {
  const stray = (Object.keys(handlers) as OutboxTopic[]).filter((t) => !topicAllowed(role, t));
  if (stray.length > 0)
    throw new WorkerRoleError(`topics not allowed for the ${role} role: ${stray.join(', ')}`);
  // The crawl role claims no topic at all; every other role must have a handler.
  if (Object.keys(handlers).length === 0 && role !== 'crawl')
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
 * the privacy service and not in the service that parses hostile input. The exceptions are
 * `discovery.closed_job_sweep`, which only moves applications through the state machine, and
 * `discovery.archive_jobs`, which touches public postings only (T-827): both run in the general
 * service, keeping the privacy role narrow (CO-13, ADR-0024), and
 * `inbox.gmail_poll`, which opens refresh tokens and so runs in the gmail service (CO-18). A name
 * not listed here is refused by every role (default deny). The list, cadences and timeouts live in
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
