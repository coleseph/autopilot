/**
 * The forwarder (T-1016): `node dist/forward.js`. It sends employers' replies on to the person's own
 * mailbox, once, and applies SES's words about each. A process of its own in the workers image, like
 * the mail service: it has no model, no outbox and no address key, and a login that may read only what
 * sending needs (migration 0182).
 */
import { pathToFileURL } from 'node:url';
import { installEgressGuard } from '@autopilot/ats-core/egress';
import { ConfigError, EXIT_CONFIG, formatConfigError } from '@autopilot/config';
import { createDataAccess, poolAuthFromEnv } from '@autopilot/db';
import {
  createLogger,
  currentOrigin,
  initMetrics,
  initTracing,
  installCrashHandlers,
  withSystemTrace,
} from '@autopilot/observability';
import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { SESClient } from '@aws-sdk/client-ses';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { SQSClient } from '@aws-sdk/client-sqs';
import { loadForwardConfig, type ForwardBootConfig } from './forward/config.js';
import { handleSesEvent } from './forward/handler.js';
import { runForwarder } from './forward/loop.js';
import { createForwardPorts } from './forward/ports.js';
import { sendBounces, type BounceDeps } from './forward/bounce.js';
import { createSesSend } from './forward/ses-send.js';
import { consumeJobMail, pause } from './inbound/consume.js';
import { emailAllowed, parseAllowList } from './notify/allowlist.js';
import { startHealthServer } from './runtime/health.js';

const EGRESS_HOSTS = ['*.amazonaws.com'] as const;
const STOP_CEILING_MS = 28_000;

export interface ForwardClients {
  readonly s3?: Pick<S3Client, 'send'>;
  readonly sqs?: Pick<SQSClient, 'send'>;
  readonly ses?: Pick<SESv2Client, 'send'>;
  /** SES v1: `SendBounce` exists only there. */
  readonly sesBounce?: Pick<SESClient, 'send'>;
}

function compose(cfg: ForwardBootConfig, clients: ForwardClients) {
  const log = createLogger({
    service: 'workers',
    env: cfg.ENV,
    version: cfg.SERVICE_VERSION,
    level: cfg.LOG_LEVEL,
  }).child({ component: 'role:forward' });
  const data = createDataAccess({
    connectionString: cfg.DATABASE_URL,
    max: cfg.DB_POOL_MAX,
    applicationName: 'autopilot-workers-forward',
    systemRole: 'autopilot_forward',
    userRole: 'autopilot_forward',
    auth: poolAuthFromEnv({
      DB_IAM_AUTH: cfg.DB_IAM_AUTH,
      DB_SSL_CA_FILE: cfg.DB_SSL_CA_FILE,
      AWS_REGION: cfg.AWS_REGION,
    }),
  });
  const region = cfg.AWS_REGION === undefined ? {} : { region: cfg.AWS_REGION };
  const s3 = clients.s3 ?? new S3Client(region);
  const key = Buffer.from(cfg.JOB_MAIL_TRIP_KEY, 'utf8');
  const list = parseAllowList(cfg.NOTIFY_ALLOW_EMAILS, undefined);
  const ports = createForwardPorts({
    data,
    s3,
    bucket: cfg.JOB_MAIL_BUCKET,
    send: createSesSend({
      client: clients.ses ?? new SESv2Client(region),
      from: cfg.FWD_FROM,
      configurationSet: cfg.FWD_CONFIGURATION_SET,
      ...(cfg.FWD_TENANT === undefined ? {} : { tenant: cfg.FWD_TENANT }),
    }),
    mailboxKey: key,
    allowed: cfg.ENV === 'prod' ? null : (a) => emailAllowed(list, a),
  });
  const config = {
    from: cfg.FWD_FROM,
    productName: cfg.PRODUCT_NAME,
    ourDomains: [cfg.JOB_MAIL_DOMAIN],
    tripKey: key,
    now: () => new Date(),
  };
  const events = {
    data,
    deleteObject: async (k: string) => {
      await s3.send(new DeleteObjectCommand({ Bucket: cfg.JOB_MAIL_BUCKET, Key: k }));
    },
    now: () => new Date(),
    trace: currentOrigin,
  };
  const bounces: BounceDeps = {
    data,
    client: clients.sesBounce ?? new SESClient(region),
    from: `mailer-daemon@fwd.${cfg.JOB_MAIL_DOMAIN}`,
    reportingMta: `fwd.${cfg.JOB_MAIL_DOMAIN}`,
    trace: currentOrigin,
    // Outside prod a bounce goes to a stranger and no allow-list can apply: none, except for the operator's trial.
    enabled: async () =>
      (cfg.ENV === 'prod' || cfg.FWD_BOUNCE_TRIAL === '1') && (await ports.switchOn()),
    log,
  };
  return {
    log,
    data,
    ports,
    config,
    events,
    bounces,
    sqs: clients.sqs ?? new SQSClient(region),
  };
}

export interface RunningForwarder {
  readonly healthPort: number;
  stop(): Promise<void>;
}

function bootConfig(env: Record<string, string | undefined>): ForwardBootConfig | null {
  try {
    return loadForwardConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    process.stderr.write(`${formatConfigError('autopilot-forward', err)}\n`);
    process.exitCode = EXIT_CONFIG;
    return null;
  }
}

export async function mainForward(
  env: Record<string, string | undefined> = process.env,
  clients: ForwardClients = {},
): Promise<RunningForwarder | null> {
  const cfg = bootConfig(env);
  if (cfg === null) return null;
  const egress = installEgressGuard({ extraAllowedHosts: EGRESS_HOSTS });
  const tracing = initTracing({ service: 'workers' });
  const meters = initMetrics({
    mode: cfg.METRICS_EXPORT ?? (cfg.ENV === 'staging' || cfg.ENV === 'prod' ? 'emf' : 'none'),
    service: 'workers',
  });
  const { log, data, ports, config, events, bounces, sqs } = compose(cfg, clients);
  const health = await startHealthServer({
    host: cfg.HEALTH_HOST,
    port: cfg.HEALTH_PORT,
    ping: () => data.ping(),
  });
  const abort = new AbortController();
  const words = consumeJobMail(
    {
      sqs,
      queueUrl: cfg.FWD_EVENT_QUEUE_URL,
      handle: (a) =>
        withSystemTrace('mail_forward', () => handleSesEvent(events, JSON.stringify(a))),
      log,
    },
    abort.signal,
  );
  const sending = runForwarder(
    {
      data,
      ports,
      config,
      trace: currentOrigin,
      log,
      bounce: () => sendBounces(bounces),
      sleep: pause,
      scope: (fn) => withSystemTrace('mail_forward', fn),
    },
    abort.signal,
  );
  health.state.ready = true;
  log.info('forwarder started', { status: egress.active ? 'egress-guarded' : 'egress-by-infra' });
  let stopping: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    health.state.stopping = true;
    abort.abort();
    await Promise.all([words, sending]);
    await meters.forceFlush().catch(() => undefined);
    await meters.shutdown();
    await tracing.shutdown().catch(() => undefined);
    await health.close();
    await data.close();
    egress.uninstall();
  };
  return { healthPort: health.port, stop: () => (stopping ??= close()) };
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
  mainForward()
    .then((running) => {
      if (running === null) return;
      for (const signal of ['SIGTERM', 'SIGINT'] as const)
        process.once(signal, () => {
          exitAfter(() => running.stop());
        });
      installCrashHandlers({
        report: ({ kind, errorClass }) => {
          process.stderr.write(`autopilot-forward: fatal ${kind} (${errorClass})\n`);
        },
        drain: () => running.stop(),
        ceilingMs: STOP_CEILING_MS,
      });
    })
    .catch((err: unknown) => {
      process.stderr.write(
        `autopilot-forward: startup failed (${err instanceof Error ? err.name : 'unknown'})\n`,
      );
      process.exit(1);
    });
}
