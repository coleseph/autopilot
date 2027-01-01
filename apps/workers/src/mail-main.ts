/**
 * The mail service (T-1014 part 3, T-1013 section 3.3): `node dist/mail.js`. It sorts employers' replies
 * that came to addresses of ours, and does nothing else. It is a process of its own in the workers
 * image and not a fifth WORKER_ROLE: the worker runtime starts DBOS, whose tables hold every workflow's
 * input, and the login of this service may not see them. It cannot send mail, and it has no way to
 * Gmail, the crawler or a user's key.
 */
import { pathToFileURL } from 'node:url';
import { installEgressGuard } from '@autopilot/ats-core/egress';
import { ConfigError, EXIT_CONFIG, formatConfigError } from '@autopilot/config';
import { screenStartText } from '@autopilot/core';
import { AwsKms, MailSetupWriter, type KeyManagementService } from '@autopilot/crypto';
import { createDataAccess, poolAuthFromEnv } from '@autopilot/db';
import {
  createGatewayEmailModel,
  createJobMailSorter,
  makeTexts,
  tidyJobMail,
} from '@autopilot/inbox';
import {
  createLogger,
  initMetrics,
  initTracing,
  installCrashHandlers,
} from '@autopilot/observability';
import { KMSClient } from '@aws-sdk/client-kms';
import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import { loadMailConfig, type MailBootConfig } from './inbound/config.js';
import { consumeJobMail } from './inbound/consume.js';
import { s3CopyMaker } from './inbound/copy-store.js';
import { createMailParser } from './inbound/parse-mail.js';
import type { RawMail } from '@autopilot/inbox/raw-mail';
import { s3JobMailStore } from './inbound/store.js';
import { tidyHourly } from './inbound/tidy-loop.js';
import { buildGateway } from './runtime/boot-context.js';
import { startHealthServer } from './runtime/health.js';

const EGRESS_HOSTS = ['api.anthropic.com', '*.amazonaws.com'] as const;
/** Longer than one message may take, shorter than ECS waits before it kills the task (30 s). */
const STOP_CEILING_MS = 28_000;
/** T-1016 section 5: the sorter looks for text versions to make every 5 seconds. */
const TEXT_EVERY_MS = 5_000;

export interface MailClients {
  readonly s3?: Pick<S3Client, 'send'>;
  readonly sqs?: Pick<SQSClient, 'send'>;
  /** T-1015: the key service the copy's data keys come from. */
  readonly kms?: Pick<KeyManagementService, 'generateDataKey'>;
  /** T-1015: the copy bucket's client. */
  readonly copyS3?: Pick<S3Client, 'send'>;
  /** The bundled parser; next to this file in the image. */
  readonly parserScript?: string;
}

/** T-1016: the text versions the forwarder asks for, when this deployment forwards at all. */
function textMaker(
  cfg: MailBootConfig,
  data: ReturnType<typeof createDataAccess>,
  shared: {
    store: ReturnType<typeof s3JobMailStore>;
    parse: (b: Uint8Array) => Promise<RawMail | null>;
  },
): (() => Promise<number>) | undefined {
  const { FWD_FROM: from, JOB_MAIL_TRIP_KEY: key } = cfg;
  if (from === undefined || key === undefined) return undefined;
  return () =>
    makeTexts({
      data,
      store: shared.store,
      parse: (b) => shared.parse(b),
      from,
      productName: cfg.PRODUCT_NAME,
      ourDomains: [cfg.JOB_MAIL_DOMAIN],
      tripKey: Buffer.from(key, 'utf8'),
      now: () => new Date(),
    });
}

/** The service's own login: the sorter's role for both kinds of transaction. */
function mailData(cfg: MailBootConfig) {
  return createDataAccess({
    connectionString: cfg.DATABASE_URL,
    max: cfg.DB_POOL_MAX,
    applicationName: 'autopilot-workers-mail',
    systemRole: 'autopilot_mail',
    userRole: 'autopilot_mail',
    auth: poolAuthFromEnv({
      DB_IAM_AUTH: cfg.DB_IAM_AUTH,
      DB_SSL_CA_FILE: cfg.DB_SSL_CA_FILE,
      AWS_REGION: cfg.AWS_REGION,
    }),
  });
}

function compose(cfg: MailBootConfig, clients: MailClients) {
  const log = createLogger({
    service: 'workers',
    env: cfg.ENV,
    version: cfg.SERVICE_VERSION,
    level: cfg.LOG_LEVEL,
  }).child({ component: 'role:mail' });
  const data = mailData(cfg);
  const region = cfg.AWS_REGION === undefined ? {} : { region: cfg.AWS_REGION };
  const fallbacks: string[] = [];
  const gateway = buildGateway({ cfg, data, fallbacks });
  for (const tag of fallbacks)
    log.warn('dev stand-in in use', { component: tag, outcome: 'fallback' });
  // The bucket and key may be set while the switch is off: copies already made are still removed.
  const copier =
    cfg.JOB_MAIL_COPY_BUCKET === undefined || cfg.JOB_MAIL_COPY_KEY_ID === undefined
      ? undefined
      : s3CopyMaker(
          clients.copyS3 ?? new S3Client(region),
          cfg.JOB_MAIL_COPY_BUCKET,
          clients.kms ?? new AwsKms(new KMSClient(region)),
          cfg.JOB_MAIL_COPY_KEY_ID,
        );
  const shared = {
    data,
    store: s3JobMailStore(clients.s3 ?? new S3Client(region), cfg.JOB_MAIL_BUCKET),
    parse: createMailParser(
      clients.parserScript ?? new URL('./mail-parse.js', import.meta.url).pathname,
    ),
    key: Buffer.from(cfg.JOB_MAIL_ADDRESS_KEY, 'utf8'),
    messageKey: Buffer.from(cfg.JOB_MAIL_MESSAGE_KEY, 'utf8'),
    ...(cfg.JOB_MAIL_TRIP_KEY === undefined
      ? {}
      : { tripKey: Buffer.from(cfg.JOB_MAIL_TRIP_KEY, 'utf8') }),
    ...(cfg.JOB_MAIL_SETUP_KEY_ID === undefined
      ? {}
      : {
          setupSealer: new MailSetupWriter(
            clients.kms ?? new AwsKms(new KMSClient(region)),
            cfg.JOB_MAIL_SETUP_KEY_ID,
          ),
        }),
    domain: cfg.JOB_MAIL_DOMAIN,
    logger: log,
  };
  const sorter = createJobMailSorter({
    ...shared,
    model: (userId) => createGatewayEmailModel(gateway, userId),
    screen: screenStartText,
    // Off until an operator sets JOB_MAIL_COPIES=1 (T-1015, Security's ruling).
    ...(cfg.JOB_MAIL_COPIES === '1' && copier !== undefined ? { copies: copier } : {}),
  });
  const tidy = (signal: AbortSignal) =>
    tidyJobMail(
      {
        ...shared,
        ...(copier === undefined ? {} : { copies: { delete: (k: string) => copier.discard(k) } }),
      },
      signal,
    );
  const texts = textMaker(cfg, data, shared);
  return { log, data, sorter, tidy, texts, sqs: clients.sqs ?? new SQSClient(region) };
}

export interface RunningMailService {
  readonly healthPort: number;
  /** Ends when the messages in hand are done and everything is closed. */
  stop(): Promise<void>;
}

export async function mainMail(
  env: Record<string, string | undefined> = process.env,
  clients: MailClients = {},
): Promise<RunningMailService | null> {
  let cfg: MailBootConfig;
  try {
    cfg = loadMailConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    process.stderr.write(`${formatConfigError('autopilot-mail', err)}\n`);
    process.exitCode = EXIT_CONFIG;
    return null;
  }
  const egress = installEgressGuard({ extraAllowedHosts: EGRESS_HOSTS });
  const tracing = initTracing({ service: 'workers' });
  const meters = initMetrics({
    mode: cfg.METRICS_EXPORT ?? (cfg.ENV === 'staging' || cfg.ENV === 'prod' ? 'emf' : 'none'),
    service: 'workers',
  });
  const { log, data, sorter, tidy, texts, sqs } = compose(cfg, clients);
  const health = await startHealthServer({
    host: cfg.HEALTH_HOST,
    port: cfg.HEALTH_PORT,
    ping: () => data.ping(),
  });
  const abort = new AbortController();
  const loop = consumeJobMail(
    { sqs, queueUrl: cfg.JOB_MAIL_QUEUE_URL, handle: (a) => sorter.handle(a), log },
    abort.signal,
  );
  const cleaning = tidyHourly(tidy, log, abort.signal);
  const texting =
    texts === undefined ? Promise.resolve() : tidyHourly(texts, log, abort.signal, TEXT_EVERY_MS);
  health.state.ready = true;
  log.info('mail service started', {
    status: egress.active ? 'egress-guarded' : 'egress-by-infra',
  });
  let stopping: Promise<void> | undefined;
  return {
    healthPort: health.port,
    stop: () =>
      (stopping ??= (async () => {
        health.state.stopping = true;
        abort.abort();
        await Promise.all([loop, cleaning, texting]);
        await meters.forceFlush().catch(() => undefined);
        await meters.shutdown();
        await tracing.shutdown().catch(() => undefined);
        await health.close();
        await data.close();
        egress.uninstall();
      })()),
  };
}

function exitAfter(stop: () => Promise<void>): void {
  setTimeout(() => process.exit(1), STOP_CEILING_MS).unref();
  stop().then(
    () => process.exit(0),
    () => process.exit(1),
  );
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  mainMail()
    .then((running) => {
      if (running === null) return;
      for (const signal of ['SIGTERM', 'SIGINT'] as const)
        process.once(signal, () => {
          exitAfter(() => running.stop());
        });
      installCrashHandlers({
        report: ({ kind, errorClass }) => {
          process.stderr.write(`autopilot-mail: fatal ${kind} (${errorClass})\n`);
        },
        drain: () => running.stop(),
        ceilingMs: STOP_CEILING_MS,
      });
    })
    .catch((err: unknown) => {
      process.stderr.write(
        `autopilot-mail: startup failed (${err instanceof Error ? err.name : 'unknown'})\n`,
      );
      process.exit(1);
    });
}
