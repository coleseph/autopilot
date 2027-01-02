/**
 * Worker boot configuration (T-701 part 1b). Every variable a worker process reads, validated once
 * at startup with the shared helpers in @autopilot/config: errors name the variable and the kind
 * of problem, never a value (AC 3).
 *
 * Both roles run the same image (ADR-0026); what each must have outside dev and test differs:
 *
 * - `general` parses hostile input and calls the models: live LLM keys and the contact keys.
 * - `privacy` unwraps user keys and erases objects: the data key, every bucket that holds user
 *   objects, the deletion ledger and the break-glass review wiring.
 *
 * Prod stays refused for the privacy role until account deletion has every external hook (only the
 * Stripe hook exists; WorkOS, Google grant and site takedown do not), so a deletion cannot report
 * success while a third party still holds the user.
 */
import {
  DeployEnv,
  VersionedKeys,
  deploymentIssues,
  groupIssues,
  groupSet,
  hasValue,
  isLocalEnv,
  LocalKmsSeed,
  localOnlyIssues,
  parseBootEnv,
  withSystemTestRefusal,
  FixtureNetworkOrigin,
  LocalFlag,
  ScheduleScale,
  requiredOutsideLocal,
  type Issue,
  type RawEnv,
} from '@autopilot/config';
import { z } from 'zod';
import { WorkerRole } from '../workflows/roles.js';
import { parseRunnerSubnets } from './runner-subnets.js';

const optional = <T extends z.ZodType>(s: T) => s.optional();
const bucket = z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/);
const kmsKey = z.string().min(1).max(2048);
/** `Name/1.0 (+https://contact-page)`: the T-301 honest user agent. */
const UserAgent = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9-]*\/[0-9][0-9A-Za-z.-]* \(\+https:\/\/[^\s)]+\)$/);

export const WorkerBootSchema = z.object({
  ENV: DeployEnv.default('dev'),
  AUTOPILOT_ENV: optional(DeployEnv),
  WORKER_ROLE: WorkerRole,
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /** T-718: `emf` in staging and prod unless set; `none` turns the metric lines off. */
  METRICS_EXPORT: optional(z.enum(['emf', 'none'])),
  SERVICE_VERSION: z.string().max(64).default('dev'),

  DATABASE_URL: z.url(),
  DBOS_DATABASE_URL: optional(z.url()),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(5),
  /** "1": connect with an IAM token as the *_login role and verify TLS against DB_SSL_CA_FILE (T-702). */
  DB_IAM_AUTH: optional(z.literal('1')),
  DB_SSL_CA_FILE: optional(z.string().min(1)),

  /**
   * How many executor slots this role may use (T-702). Set, the task leases a slot at boot and runs DBOS
   * under that slot's executor id; unset (dev, tests), one fixed executor id per role as before. Size it
   * to twice the desired count so a rolling deploy can start a task before the old one stops.
   */
  WORKER_MAX_SLOTS: optional(z.coerce.number().int().min(1).max(64)),

  /** Liveness and readiness for the container health check; loopback by default. */
  HEALTH_HOST: z.string().default('127.0.0.1'),
  HEALTH_PORT: z.coerce.number().int().min(0).max(65535).default(8081),

  WEB_ORIGIN: z.url().default('http://localhost:3000'),

  AWS_REGION: optional(z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/)),
  KMS_DATA_KEY_ID: optional(kmsKey),
  KMS_CREDENTIALS_KEY_ID: optional(kmsKey),
  /** The shared-copies CMK (T-969 D8): one data key per copy an employer receives. Privacy role only. */
  KMS_SHARED_COPIES_KEY_ID: optional(kmsKey),
  /** The S3 objects CMK: Transcribe writes its output under it. */
  KMS_OBJECTS_KEY_ID: optional(kmsKey),
  /** The notify CMK: the workers open push subscription secrets with it (T-717). */
  KMS_NOTIFY_KEY_ID: optional(kmsKey),
  /** Resume import staging keys (T-203, ADR-0026 amendment); general role only. */
  KMS_IMPORT_KEY_ID: optional(kmsKey),
  /** Dev and test only: the seed shared with the API under `pnpm dev:stack` (local KMS keys). */
  LOCAL_KMS_SEED: optional(LocalKmsSeed),
  /** T-728 system test only (dev/test, never in a deployed process): the fixture network. */
  FIXTURE_NETWORK_ORIGIN: optional(FixtureNetworkOrigin),
  /** T-728 D4: the dev/test object directory shared with the API (absolute path). */
  DEV_OBJECT_DIR: optional(z.string().regex(/^\/[^\0]*$/)),
  /** T-728 D5: extract resumes in the locked local sandbox child instead of the Lambda. */
  RESUME_EXTRACT_LOCAL: optional(LocalFlag),
  /** T-728 D7: divides scheduler periods (only periods) for the system test. */
  SCHEDULE_SCALE: optional(ScheduleScale),
  S3_QUARANTINE_BUCKET: optional(bucket),
  S3_DOCUMENTS_BUCKET: optional(bucket),
  S3_TRACES_BUCKET: optional(bucket),
  /** clamd for the upload scan (T-716); both or neither. Without it uploads stay pending. */
  CLAMD_HOST: optional(z.string().min(1)),
  CLAMD_PORT: optional(z.coerce.number().int().min(1).max(65535)),
  DELETION_LEDGER_BUCKET: optional(bucket),
  /** The Object Lock bucket and key of the audit export (CO-20); both or neither. */
  AUDIT_EXPORT_BUCKET: optional(bucket),
  KMS_AUDIT_EXPORT_KEY_ID: optional(kmsKey),

  // scripted: the T-728 system test only (refused outside dev/test by systemTestIssues).
  LLM_MODE: optional(z.enum(['replay', 'record', 'live', 'scripted'])),
  LLM_ALLOW_LIVE: optional(z.literal('1')),
  /**
   * The most the product may spend on models in one UTC day, in USD (T-980 D4). Cut into pots; a
   * missing ceiling must not mean no ceiling, so it is required whenever the live transport is on.
   */
  LLM_DAILY_CEILING_USD: optional(z.coerce.number().positive().max(1_000)),
  CI: optional(z.string()),
  ANTHROPIC_API_KEY: optional(z.string().min(20)),
  VOYAGE_API_KEY: optional(z.string().min(20)),
  /** Replay fixtures for dev and test; missing fixtures fail the call, never reach a provider. */
  LLM_REPLAY_DIR: z.string().default('fixtures/llm-replay'),
  /**
   * "1": backlog enrichment goes through the Message Batches API (T-713 part 3b): the
   * discovery.enrich_batch job runs, and the gateway uses the shared database budget and response
   * cache, which the batch path needs. Off by default.
   */
  ENRICH_BATCH: optional(z.literal('1')),
  /**
   * "1": the source finders run (T-971): the three source_finder.* jobs are registered. They need
   * the crawl store, like the board health pass. Off by default.
   */
  SOURCE_FINDERS: optional(z.literal('1')),
  /** "1": the Common Crawl index finder runs too. Its own switch, off until its terms are cleared. */
  SOURCE_FINDER_INDEX: optional(z.literal('1')),
  /**
   * "1": enrichment uses the combined extractJobFacts route, one model call per posting instead of
   * two (T-713 AC 2). Off by default; turn it on only after the route's live eval passes both old
   * routes' gates.
   */
  ENRICH_COMBINED_ROUTE: optional(z.literal('1')),

  CONTACT_KEYS: optional(VersionedKeys),
  OUTREACH_USER_AGENT: optional(UserAgent),

  STRIPE_SECRET_KEY: optional(z.string().regex(/^(rk|sk)_(test|live)_[A-Za-z0-9]{16,}$/)),
  /** Every retained K_billing (`1:<base64>,...`), for duplicate-card fingerprints. */
  STRIPE_BILLING_HMAC_KEYS: optional(VersionedKeys),

  /** Privacy role: deletes the user at WorkOS on account deletion (workos.delete_user). */
  WORKOS_API_KEY: optional(z.string().min(16)),

  GOOGLE_OAUTH_CLIENT_ID: optional(z.string().min(8)),
  GOOGLE_OAUTH_CLIENT_SECRET: optional(z.string().min(8)),
  GMAIL_REDIRECT_URI: optional(z.url()),
  /** projects/<p>/topics/<t>: where Gmail publishes mailbox changes. */
  GMAIL_PUSH_TOPIC: optional(
    z.string().regex(/^projects\/[a-z][a-z0-9-]{4,29}\/topics\/[A-Za-z][\w.~+%-]{2,254}$/),
  ),

  /**
   * Shared crawl budget (T-714, ADR-0027): the ElastiCache Valkey endpoint as `rediss://host:6379`
   * (`redis://` only in dev and test), the workers' IAM cache user (output KvWorkersUser), the cache
   * name for the IAM token, and the HMAC secret for crawl keys (`crawl-key-secret`, never the API's).
   * Without them board crawling stays off: it never runs on a per-process budget.
   */
  CRAWL_KV_URL: optional(z.string().regex(/^rediss?:\/\/[^\s]+$/)),
  CRAWL_KV_KEY_SECRET: optional(z.string().min(32)),
  CRAWL_KV_USER: optional(z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/)),
  CRAWL_KV_CACHE_NAME: optional(z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/)),
  /** Every retained K_notify (`1:<base64>,...`): unsubscribe tokens and suppression hashes (T-717). */
  NOTIFY_KEYS: optional(VersionedKeys),
  /** The one address mail is sent from (the IAM policy pins `ses:FromAddress` to it). */
  SES_FROM_ADDRESS: optional(z.email()),
  SES_CONFIGURATION_SET: optional(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)),
  /** The bounce and complaint queue the notify loop drains. */
  NOTIFY_EVENTS_QUEUE_URL: optional(
    z
      .url()
      .refine((u) => new URL(u).protocol === 'https:' && /(^|\.)sqs\./.test(new URL(u).hostname)),
  ),
  /** The Secrets Manager id of the VAPID key pair (read on the first push). */
  NOTIFY_VAPID_SECRET_ID: optional(z.string().regex(/^[\w/+=.@-]{1,512}$/)),
  /** The Secrets Manager id of the APNs key and ids (T-934). Optional: unset leaves APNs off in staging and prod. */
  NOTIFY_APNS_SECRET_ID: optional(z.string().regex(/^[\w/+=.@-]{1,512}$/)),
  /**
   * FCM through Google workload identity federation (T-934 D6, D7): the Firebase project id, the
   * federation provider's audience and the service account it impersonates. All three, or FCM is off.
   * None is a secret; there is no Google key file.
   */
  NOTIFY_FCM_PROJECT_ID: optional(z.string().regex(/^[a-z][a-z0-9-]{4,29}$/)),
  NOTIFY_FCM_AUDIENCE: optional(
    z.string().regex(/^\/\/iam\.googleapis\.com\/[A-Za-z0-9/_.-]{10,300}$/),
  ),
  NOTIFY_FCM_SERVICE_ACCOUNT: optional(z.string().regex(/^[a-z0-9.@-]{10,120}$/)),

  /**
   * Outside prod the senders refuse everyone not listed here (T-717): `NOTIFY_ALLOW_EMAILS` is a
   * comma list of addresses and `@domain` entries, `NOTIFY_ALLOW_USER_IDS` of user ids for push.
   * Empty means nobody. Ignored in prod. Not part of the notify group: unset is a valid, closed state.
   */
  NOTIFY_ALLOW_EMAILS: optional(z.string().max(2000)),
  NOTIFY_ALLOW_USER_IDS: optional(z.string().max(2000)),

  /**
   * The cloud runner's launcher (T-759): the ECS cluster, the runner's task definition family, each
   * hiring system's runner subnets as JSON (`{"greenhouse":["subnet-..."],...}`), the runner's
   * security group, the hand-off bucket and the key that bucket encrypts with. All six, or this
   * worker leaves `workflow.submit` alone. None of them opens a send route: that is the T-959 switch.
   */
  AUTO_RUNNER_CLUSTER: optional(z.string().regex(/^[A-Za-z0-9:/_-]{1,255}$/)),
  AUTO_RUNNER_TASK_DEFINITION: optional(z.string().regex(/^[A-Za-z0-9_-]{1,255}$/)),
  AUTO_RUNNER_SUBNETS: optional(z.string().max(4000)),
  AUTO_RUNNER_SECURITY_GROUP: optional(z.string().regex(/^sg-[0-9a-f]{8,17}$/)),
  AUTO_RUNNER_HANDOFF_BUCKET: optional(bucket),
  AUTO_RUNNER_KMS_KEY_ID: optional(kmsKey),

  BREAKGLASS_REVIEW_FUNCTION: optional(z.string().regex(/^[A-Za-z0-9:_-]{1,140}$/)),
  /** The no-egress resume extractor Lambda (T-203 section 4.1); name or ARN. */
  RESUME_EXTRACT_FUNCTION: optional(z.string().regex(/^[A-Za-z0-9:_-]{1,140}$/)),
  BREAKGLASS_DB_LOG_GROUP: optional(z.string().regex(/^[\w#./-]{1,512}$/)),
});
export type WorkerBootConfig = Readonly<z.output<typeof WorkerBootSchema>>;
type Key = keyof z.input<typeof WorkerBootSchema>;

/** All-or-nothing integration groups. */
export const WORKER_GROUPS = {
  storage: ['S3_QUARANTINE_BUCKET', 'S3_DOCUMENTS_BUCKET'],
  clamd: ['CLAMD_HOST', 'CLAMD_PORT'],
  stripe: ['STRIPE_SECRET_KEY', 'STRIPE_BILLING_HMAC_KEYS'],
  gmail: [
    'GOOGLE_OAUTH_CLIENT_ID',
    'GOOGLE_OAUTH_CLIENT_SECRET',
    'GMAIL_REDIRECT_URI',
    'GMAIL_PUSH_TOPIC',
  ],
  breakglass: ['BREAKGLASS_REVIEW_FUNCTION', 'BREAKGLASS_DB_LOG_GROUP'],
  auditExport: ['AUDIT_EXPORT_BUCKET', 'KMS_AUDIT_EXPORT_KEY_ID'],
  crawl: ['CRAWL_KV_URL', 'CRAWL_KV_KEY_SECRET'],
  /** T-759: the cloud runner's launcher. Where the lane is not deployed, none is set. */
  autoRunner: [
    'AUTO_RUNNER_CLUSTER',
    'AUTO_RUNNER_TASK_DEFINITION',
    'AUTO_RUNNER_SUBNETS',
    'AUTO_RUNNER_SECURITY_GROUP',
    'AUTO_RUNNER_HANDOFF_BUCKET',
    'AUTO_RUNNER_KMS_KEY_ID',
  ],
  /** Email, push and the bounce loop together (T-717): all of it, or the memory senders in dev. */
  notify: [
    'KMS_NOTIFY_KEY_ID',
    'NOTIFY_KEYS',
    'SES_FROM_ADDRESS',
    'SES_CONFIGURATION_SET',
    'NOTIFY_EVENTS_QUEUE_URL',
    'NOTIFY_VAPID_SECRET_ID',
  ],
} as const satisfies Record<string, readonly Key[]>;
export type WorkerGroup = keyof typeof WORKER_GROUPS;

/** What each role cannot run without outside dev and test (beyond DATABASE_URL and WORKER_ROLE). */
export const ROLE_REQUIRED_OUTSIDE_DEV = {
  general: [
    'AWS_REGION',
    'LLM_MODE',
    'ANTHROPIC_API_KEY',
    'VOYAGE_API_KEY',
    'CONTACT_KEYS',
    'WEB_ORIGIN',
    // The locked copy of the audit trail (CO-20): no staging or prod worker runs without it.
    ...WORKER_GROUPS.auditExport,
  ],
  privacy: [
    'AWS_REGION',
    'KMS_DATA_KEY_ID',
    'KMS_SHARED_COPIES_KEY_ID',
    // Account deletion hooks (T-701 1e): Gmail grant revoke, Stripe cancel, WorkOS user delete.
    'KMS_CREDENTIALS_KEY_ID',
    'STRIPE_SECRET_KEY',
    'WORKOS_API_KEY',
    ...WORKER_GROUPS.storage,
    'S3_TRACES_BUCKET',
    'DELETION_LEDGER_BUCKET',
    ...WORKER_GROUPS.breakglass,
  ],
  // CO-18: mailbox sync, undo, disconnect and the poll. The only role that opens a refresh token
  // in normal operation; it calls the classifier model and no embedding model.
  gmail: [
    'AWS_REGION',
    'LLM_MODE',
    'ANTHROPIC_API_KEY',
    'KMS_CREDENTIALS_KEY_ID',
    ...WORKER_GROUPS.gmail,
  ],
  // T-950: the board crawl's lane loops. The shared per-host budget is not optional (AB-04), and the
  // crawler's honest user agent names our origin.
  crawl: ['AWS_REGION', 'WEB_ORIGIN', ...WORKER_GROUPS.crawl],
} as const satisfies Record<WorkerRole, readonly Key[]>;

export function workerGroupEnabled(cfg: WorkerBootConfig, group: WorkerGroup): boolean {
  return groupSet(cfg as unknown as RawEnv, WORKER_GROUPS[group]);
}

/**
 * The groups a role is held to. The privacy role uses only the Stripe secret key (subscription
 * cancel on deletion) and no Gmail sync settings; the gmail role uses only the Gmail settings.
 */
function groupsFor(role: WorkerRole): Partial<Record<WorkerGroup, readonly string[]>> {
  if (role === 'gmail') return { gmail: WORKER_GROUPS.gmail };
  if (role === 'crawl') return { crawl: WORKER_GROUPS.crawl };
  if (role === 'privacy')
    return { storage: WORKER_GROUPS.storage, breakglass: WORKER_GROUPS.breakglass };
  return Object.fromEntries(Object.entries(WORKER_GROUPS).filter(([group]) => group !== 'gmail'));
}

/**
 * CO-18 (TM-INB-01): the Gmail settings and the credentials key belong to the gmail role. The
 * general role refuses them, so a leftover setting cannot quietly bring token decrypt back there.
 */
function gmailOnlyIssues(raw: RawEnv, cfg: WorkerBootConfig): Issue[] {
  if (cfg.WORKER_ROLE !== 'general') return [];
  return (['KMS_CREDENTIALS_KEY_ID', ...WORKER_GROUPS.gmail] as const)
    .filter((k) => hasValue(raw, k))
    .map((k) => ({ path: k, message: 'is for the gmail role only (CO-18)' }));
}

/** The crawl store: IAM over TLS outside dev and test; a plain local Valkey only in dev and test. */
function crawlIssues(raw: RawEnv, cfg: WorkerBootConfig): Issue[] {
  const url = cfg.CRAWL_KV_URL;
  if (url === undefined) return [];
  const issues: Issue[] = [];
  if (url.startsWith('rediss://')) {
    for (const k of ['CRAWL_KV_USER', 'CRAWL_KV_CACHE_NAME', 'AWS_REGION'] as const)
      if (!hasValue(raw, k))
        issues.push({ path: k, message: 'is required with a rediss:// crawl store' });
  } else if (!isLocalEnv(cfg.ENV)) {
    issues.push({
      path: 'CRAWL_KV_URL',
      message: 'must be rediss:// (IAM over TLS) outside dev and test',
    });
  }
  return issues;
}

function llmIssues(raw: RawEnv, cfg: WorkerBootConfig): Issue[] {
  const issues: Issue[] = [];
  if (cfg.LLM_MODE === 'record')
    issues.push({ path: 'LLM_MODE', message: 'record is for the eval harness, never a worker' });
  const callsModels = cfg.WORKER_ROLE === 'general' || cfg.WORKER_ROLE === 'gmail';
  if (!isLocalEnv(cfg.ENV) && callsModels && hasValue(raw, 'LLM_MODE'))
    if (cfg.LLM_MODE !== 'live')
      issues.push({ path: 'LLM_MODE', message: 'must be live outside dev and test' });
  if (cfg.LLM_MODE === 'live') {
    if (cfg.LLM_ALLOW_LIVE === undefined)
      issues.push({ path: 'LLM_ALLOW_LIVE', message: 'is required when LLM_MODE=live' });
    if (cfg.LLM_DAILY_CEILING_USD === undefined)
      issues.push({ path: 'LLM_DAILY_CEILING_USD', message: 'is required when LLM_MODE=live' });
    // The gmail role classifies mail and embeds nothing, so it is never given the Voyage key.
    const keys =
      cfg.WORKER_ROLE === 'gmail'
        ? (['ANTHROPIC_API_KEY'] as const)
        : (['ANTHROPIC_API_KEY', 'VOYAGE_API_KEY'] as const);
    for (const k of keys)
      if (!hasValue(raw, k)) issues.push({ path: k, message: 'is required when LLM_MODE=live' });
  }
  return issues;
}

function awsIssues(raw: RawEnv, cfg: WorkerBootConfig): Issue[] {
  const issues: Issue[] = [];
  const awsKeys: readonly Key[] = [
    'KMS_DATA_KEY_ID',
    'KMS_CREDENTIALS_KEY_ID',
    'KMS_OBJECTS_KEY_ID',
    ...WORKER_GROUPS.notify,
    'KMS_IMPORT_KEY_ID',
    'RESUME_EXTRACT_FUNCTION',
    'S3_QUARANTINE_BUCKET',
    'S3_DOCUMENTS_BUCKET',
    'S3_TRACES_BUCKET',
    'DELETION_LEDGER_BUCKET',
    ...WORKER_GROUPS.auditExport,
    ...WORKER_GROUPS.breakglass,
    ...WORKER_GROUPS.autoRunner,
  ];
  if (cfg.DB_IAM_AUTH !== undefined && !hasValue(raw, 'AWS_REGION'))
    issues.push({ path: 'AWS_REGION', message: 'is required with DB_IAM_AUTH' });
  if (awsKeys.some((k) => hasValue(raw, k)) && !hasValue(raw, 'AWS_REGION'))
    issues.push({ path: 'AWS_REGION', message: 'is required when a KMS key or bucket is set' });
  if (
    cfg.WORKER_ROLE === 'gmail' &&
    workerGroupEnabled(cfg, 'gmail') &&
    !isLocalEnv(cfg.ENV) &&
    !hasValue(raw, 'KMS_CREDENTIALS_KEY_ID')
  )
    issues.push({
      path: 'KMS_CREDENTIALS_KEY_ID',
      message: 'is required with Gmail outside dev and test',
    });
  issues.push(...resumeImportIssues(raw, cfg), ...autoRunnerIssues(raw, cfg));
  if (hasValue(raw, 'KMS_OBJECTS_KEY_ID') && !workerGroupEnabled(cfg, 'storage'))
    issues.push({
      path: 'KMS_OBJECTS_KEY_ID',
      message: 'needs the storage buckets (voice practice)',
    });
  return issues;
}

/**
 * Resume import (T-203): the general role only. The extractor needs the storage buckets, and
 * outside dev and test a real import key (the local KMS cannot be used there).
 */
function resumeImportIssues(raw: RawEnv, cfg: WorkerBootConfig): Issue[] {
  const issues: Issue[] = [];
  const set = (['KMS_IMPORT_KEY_ID', 'RESUME_EXTRACT_FUNCTION'] as const).filter((k) =>
    hasValue(raw, k),
  );
  if (cfg.WORKER_ROLE !== 'general') {
    for (const k of set) issues.push({ path: k, message: 'is for the general role only' });
    return issues;
  }
  if (!hasValue(raw, 'RESUME_EXTRACT_FUNCTION')) return issues;
  if (!workerGroupEnabled(cfg, 'storage'))
    issues.push({ path: 'RESUME_EXTRACT_FUNCTION', message: 'needs the storage buckets' });
  if (!isLocalEnv(cfg.ENV) && !hasValue(raw, 'KMS_IMPORT_KEY_ID'))
    issues.push({
      path: 'KMS_IMPORT_KEY_ID',
      message: 'is required with RESUME_EXTRACT_FUNCTION outside dev and test',
    });
  return issues;
}

/** The runner's launcher (T-759): the general role only, and subnets for every hiring system. */
function autoRunnerIssues(raw: RawEnv, cfg: WorkerBootConfig): Issue[] {
  const set = WORKER_GROUPS.autoRunner.filter((k) => hasValue(raw, k));
  if (cfg.WORKER_ROLE !== 'general')
    return set.map((k) => ({ path: k, message: 'is for the general role only' }));
  if (cfg.AUTO_RUNNER_SUBNETS !== undefined && parseRunnerSubnets(cfg.AUTO_RUNNER_SUBNETS) === null)
    return [
      {
        path: 'AUTO_RUNNER_SUBNETS',
        message: 'must be JSON naming at least one subnet id for every hiring system, and no other',
      },
    ];
  return [];
}

function crossChecks(raw: RawEnv, cfg: WorkerBootConfig): Issue[] {
  const issues: Issue[] = [
    ...groupIssues(raw, groupsFor(cfg.WORKER_ROLE)),
    ...crawlIssues(raw, cfg),
    ...deploymentIssues(cfg.ENV, cfg.AUTOPILOT_ENV),
    ...requiredOutsideLocal(cfg.ENV, raw, ROLE_REQUIRED_OUTSIDE_DEV[cfg.WORKER_ROLE]),
    ...llmIssues(raw, cfg),
    ...awsIssues(raw, cfg),
    ...gmailOnlyIssues(raw, cfg),
    ...localOnlyIssues(cfg.ENV, raw, ['LOCAL_KMS_SEED']),
  ];
  if (
    cfg.STRIPE_SECRET_KEY !== undefined &&
    cfg.STRIPE_SECRET_KEY.includes('_live_') !== (cfg.ENV === 'prod')
  )
    issues.push({
      path: 'STRIPE_SECRET_KEY',
      message: 'live keys only in prod, test keys elsewhere',
    });
  if (cfg.DEV_OBJECT_DIR !== undefined && cfg.FIXTURE_NETWORK_ORIGIN === undefined)
    issues.push({ path: 'FIXTURE_NETWORK_ORIGIN', message: 'is required with DEV_OBJECT_DIR' });
  if (cfg.RESUME_EXTRACT_LOCAL !== undefined && cfg.DEV_OBJECT_DIR === undefined)
    issues.push({ path: 'DEV_OBJECT_DIR', message: 'is required with RESUME_EXTRACT_LOCAL' });
  if (!isLocalEnv(cfg.ENV) && new URL(cfg.WEB_ORIGIN).protocol !== 'https:')
    issues.push({ path: 'WEB_ORIGIN', message: 'must be https outside dev and test' });
  return issues;
}

/** Validates the whole environment; throws ConfigError naming variables only. */
export function loadWorkerConfig(env: RawEnv = process.env): WorkerBootConfig {
  return withSystemTestRefusal(env, () => parseBootEnv(WorkerBootSchema, env, crossChecks));
}
