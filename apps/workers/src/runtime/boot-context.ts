/**
 * Shared pieces of the worker composition root (T-701 part 1b): the context every builder gets,
 * the model gateway and embedder, and KMS. Nothing here reads process.env; everything comes from
 * the validated WorkerBootConfig, and network clients can be injected by tests.
 */
import { AI_CONSENT_VERSION } from '@autopilot/contracts';
import { AwsKms, LocalKms, type KeyManagementService } from '@autopilot/crypto';
import { createDataAccess, poolAuthFromEnv, type DataAccessHandle } from '@autopilot/db';
import {
  createAnthropicTransport,
  createDbBudget,
  createDbActiveUsers,
  createPlanLimits,
  type ActiveUsersPort,
  createDbConsent,
  createDbLedger,
  createDbSharedCache,
  createEmbedder,
  createGateway,
  createReplayTransport,
  resolveMode,
  selectEmbeddingTransport,
  type BatchGateway,
  type ConsentPort,
  type Embedder,
  type Gateway,
} from '@autopilot/llm-gateway';
import { createLogger, type Logger } from '@autopilot/observability';
import type { ECSClient } from '@aws-sdk/client-ecs';
import { KMSClient } from '@aws-sdk/client-kms';
import type { LambdaClient } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import type { SQSClient } from '@aws-sdk/client-sqs';
import { isLocalEnv, withFixtureNetwork } from '@autopilot/config';
import type { SesClientLike } from '../notify/ses.js';
import type { SecretsClientLike } from '../notify/vapid.js';
import type { WorkerRole } from '../workflows/roles.js';
import type { WorkerBootConfig } from './config.js';
import { lazyScriptedTransport } from './dev-llm.js';

/** A builder refused to compose (a stand-in outside dev/test, a missing piece). Value-free. */
export class WorkerCompositionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerCompositionError';
  }
}

/** Network clients tests may replace. Anything left out is built from the config. */
export interface WorkerClients {
  readonly s3?: Pick<S3Client, 'send'>;
  readonly kms?: KeyManagementService;
  /** T-717: the SES v2, SQS and Secrets Manager clients (a test passes fakes). */
  readonly ses?: SesClientLike;
  readonly sqs?: Pick<SQSClient, 'send'>;
  readonly secrets?: SecretsClientLike;
  readonly lambda?: Pick<LambdaClient, 'send'>;
  /** T-759: the ECS client of the runner's launcher. */
  readonly ecs?: Pick<ECSClient, 'send'>;
  readonly fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface WorkerCtx {
  readonly cfg: WorkerBootConfig;
  readonly role: WorkerRole;
  readonly log: Logger;
  readonly data: DataAccessHandle;
  readonly region: { region?: string };
  readonly clients: WorkerClients;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** Stand-ins in use (dev/test only). */
  readonly fallbacks: string[];
  /** Topics or jobs this process leaves unhandled because their integration is not configured. */
  readonly disabled: string[];
  /** Connections the composition opened, closed on shutdown after the database. */
  readonly closers: (() => Promise<void>)[];
}

/** What the model gateway needs of a process: the mail service (mail-main.ts) has no WorkerCtx. */
export interface GatewayCtx {
  readonly cfg: Pick<
    WorkerBootConfig,
    | 'ENV'
    | 'LLM_MODE'
    | 'LLM_ALLOW_LIVE'
    | 'CI'
    | 'ANTHROPIC_API_KEY'
    | 'LLM_REPLAY_DIR'
    | 'LLM_DAILY_CEILING_USD'
    | 'ENRICH_BATCH'
  >;
  readonly data: DataAccessHandle;
  readonly fallbacks: string[];
}

export function workerContext(
  cfg: WorkerBootConfig,
  role: WorkerRole,
  clients: WorkerClients,
): WorkerCtx {
  const log = createLogger({
    service: 'workers',
    env: cfg.ENV,
    version: cfg.SERVICE_VERSION,
    level: cfg.LOG_LEVEL,
  }).child({ component: `role:${role}` });
  const data = createDataAccess({
    connectionString: cfg.DATABASE_URL,
    max: cfg.DB_POOL_MAX,
    applicationName: `autopilot-workers-${role}`,
    // The worker logins cannot SET ROLE autopilot_app (T-702 follow-up). The Gmail fleet runs both
    // kinds of transaction as its own narrow group role (CO-28).
    ...(role === 'gmail'
      ? { systemRole: 'autopilot_gmail' as const, userRole: 'autopilot_gmail' as const }
      : { userRole: 'autopilot_worker' as const }),
    auth: poolAuthFromEnv({
      DB_IAM_AUTH: cfg.DB_IAM_AUTH,
      DB_SSL_CA_FILE: cfg.DB_SSL_CA_FILE,
      AWS_REGION: cfg.AWS_REGION,
    }),
  });
  return {
    cfg,
    role,
    log,
    data,
    region: cfg.AWS_REGION === undefined ? {} : { region: cfg.AWS_REGION },
    clients,
    fetch: withFixtureNetwork(
      cfg.ENV,
      cfg.FIXTURE_NETWORK_ORIGIN,
      clients.fetch ?? ((url, init) => fetch(url, init)),
    ),
    // T-728: the fixture network is a dev/test stand-in like the others, so boot names it.
    fallbacks: cfg.FIXTURE_NETWORK_ORIGIN === undefined ? [] : ['fixture-network'],
    disabled: [],
    closers: [],
  };
}

/** Records a dev/test stand-in, or refuses it outside dev and test. */
export function localOnly(
  ctx: { readonly cfg: Pick<WorkerBootConfig, 'ENV'>; readonly fallbacks: string[] },
  what: string,
  tag: string,
): void {
  if (!isLocalEnv(ctx.cfg.ENV))
    throw new WorkerCompositionError(`${what} is for dev and test only`);
  if (!ctx.fallbacks.includes(tag)) ctx.fallbacks.push(tag);
}

export function s3Client(ctx: WorkerCtx): Pick<S3Client, 'send'> {
  return ctx.clients.s3 ?? new S3Client(ctx.region);
}

/**
 * AWS KMS when the key is configured; otherwise the in-process emulator (dev/test). Without
 * LOCAL_KMS_SEED the emulator's key lives in this process only, so data the API wrapped cannot be
 * unwrapped here; with it (`pnpm dev:stack`) the key is derived under the same label as the API's.
 */
export function kmsFor(
  ctx: WorkerCtx,
  keyId: string | undefined,
  tag: string,
  label: 'data' | 'credentials' | 'notify' | 'import',
) {
  if (keyId !== undefined) {
    const kms = ctx.clients.kms ?? new AwsKms(new KMSClient(ctx.region));
    return { kms, keyId };
  }
  localOnly(ctx, `the local KMS for ${tag}`, 'local-kms');
  const local = new LocalKms();
  const seed = ctx.cfg.LOCAL_KMS_SEED;
  const localKeyId = seed === undefined ? local.createKey() : local.deriveKey(seed, label);
  return { kms: local as KeyManagementService, keyId: localKeyId };
}

/**
 * The model gateway (ADR-0008, packages/llm-gateway only). Replay in dev and test; live needs the
 * explicit opt-in the config already checked. A missing replay fixture fails the call, so a dev
 * worker never reaches a provider by accident.
 */
export function buildModels(ctx: WorkerCtx): {
  gateway: Gateway & BatchGateway;
  embedder: Embedder;
} {
  const { cfg } = ctx;
  const ledger = createDbLedger(ctx.data);
  const gateway = buildGateway(ctx, ledger);
  const embedding = selectEmbeddingTransport({
    LLM_MODE: cfg.LLM_MODE,
    LLM_ALLOW_LIVE: cfg.LLM_ALLOW_LIVE,
    CI: cfg.CI,
    VOYAGE_API_KEY: cfg.VOYAGE_API_KEY,
  });
  return {
    gateway,
    embedder: createEmbedder({
      transport: embedding.transport,
      ledger,
      consent: buildConsent(ctx),
    }),
  };
}

/**
 * The consent port every model, embedding and speech call asks (T-924 D4): one read of the user's own
 * answer per call, with no cache, so a withdrawal stops the next call. There is no allow-all here;
 * the test double lives in the gateway's testing export and a boundaries rule keeps it out of this file.
 */
export function buildConsent(ctx: Pick<WorkerCtx, 'data'>): ConsentPort {
  return createDbConsent(ctx.data, { version: AI_CONSENT_VERSION });
}

const activeUsersByCtx = new WeakMap<object, ActiveUsersPort>();
/** One reader of the active people count per process, shared by the gateway and the pacing. */
export function activeUsersFor(ctx: Pick<WorkerCtx, 'data'>): ActiveUsersPort {
  let port = activeUsersByCtx.get(ctx);
  if (port === undefined) {
    port = createDbActiveUsers(ctx.data);
    activeUsersByCtx.set(ctx, port);
  }
  return port;
}

/**
 * The model gateway alone, for a role that calls models but embeds nothing (the gmail role, CO-18, and the mail service):
 * it is never handed the embedding key.
 */
export function buildGateway(
  ctx: GatewayCtx,
  ledger = createDbLedger(ctx.data),
): Gateway & BatchGateway {
  const { cfg } = ctx;
  const modeEnv = { LLM_MODE: cfg.LLM_MODE, LLM_ALLOW_LIVE: cfg.LLM_ALLOW_LIVE, CI: cfg.CI };
  const mode = resolveMode(modeEnv);
  if (mode === 'record') throw new WorkerCompositionError('LLM_MODE=record is never a worker mode');
  if (mode === 'replay') localOnly(ctx, 'replayed model answers', 'replay-llm');
  if (mode === 'scripted') localOnly(ctx, 'scripted model answers', 'scripted-llm');
  const transport =
    mode === 'live'
      ? createAnthropicTransport(
          cfg.ANTHROPIC_API_KEY === undefined ? {} : { apiKey: cfg.ANTHROPIC_API_KEY },
        )
      : mode === 'scripted'
        ? lazyScriptedTransport()
        : createReplayTransport(cfg.LLM_REPLAY_DIR);
  return createGateway({
    transport,
    ledger,
    consent: buildConsent(ctx),
    // The route-day cap must hold across worker tasks, so every process uses the atomic database
    // budget (T-712). The shared response cache is for the batch path (T-713 part 3b), whose
    // answers must survive between runs, so it stays behind that flag.
    budget: createDbBudget(ctx.data),
    // The user's limits come from the plan, in two shares (T-980).
    userLimits: createPlanLimits(ctx.data),
    // The day's ceiling and the people the route limits follow (T-980 D4, D5).
    ...(cfg.LLM_DAILY_CEILING_USD === undefined ? {} : { ceilingUsd: cfg.LLM_DAILY_CEILING_USD }),
    activeUsers: activeUsersFor(ctx),
    ...(cfg.ENRICH_BATCH === '1' ? { cache: createDbSharedCache(ctx.data) } : {}),
  });
}
