/**
 * The general role's wiring (T-701 part 1b, ADR-0026): every workflow that parses hostile input or
 * calls a model. Its task role has no data-key statement and no credentials-key statement, so
 * nothing here may unwrap a user DEK or open a Gmail refresh token (mail lives in boot-gmail, CO-18).
 */
import { createStripeAdapter } from '@autopilot/billing';
import { freshChecksGuard, VOICE_PRACTICE_CHECKS, isLocalEnv } from '@autopilot/config';
import { ImportKeyService } from '@autopilot/crypto';
import { readSystemCheck } from '@autopilot/db';
import {
  createGatewayClassifier,
  createMatcher,
  createTrigramIndex,
  TAXONOMY,
  taxonomyExemplars,
} from '@autopilot/intents';
import {
  CRAWL_KEY_PREFIX,
  createValkeyKv,
  createValkeyKvWithIam,
  iamTokenProvider,
  MemoryKv,
} from '@autopilot/kv';
import { DEFAULT_LIMITS, type Gateway } from '@autopilot/llm-gateway';
import {
  aggregatorHostPolicies,
  boardConnectors,
  crawlerUserAgent,
  discoveryConnectors,
} from '@autopilot/sources';
import { createTermsFetcher } from '../terms-watch/fetcher.js';
import { clamdScanner, createEicarScanner, type Scanner } from '@autopilot/files';
import { createAwsTranscribeAdapter } from '@autopilot/speech';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { SQSClient } from '@aws-sdk/client-sqs';
import { randomBytes } from 'node:crypto';
import { registerAgentRun } from '../agents/workflow.js';
import { createOutreachRecord } from '../agents/service-deps.js';
import {
  createLimiter,
  createS3ScanStore,
  registerFilesScan,
  startSignatureMonitor,
} from '../files/index.js';
import { registerPrepareAnswers } from '../answers/workflow.js';
import { registerDraftWorkflow } from '../draft/workflow.js';
import type { QuestionMatcher } from '../apply/fields.js';
import { billingSignalHooks } from '../billing/signals.js';
import { registerBillingSync } from '../billing/sync.js';
import { createWorkerDiscoveryRuntime, deferredCrawlStore } from '../discovery/index.js';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';
import { fixtureResolver, fixtureTransport } from '../discovery/fixture-transport.js';
import { registerPrepPack } from '../coach/workflow.js';
import { registerMatchProfile } from '../match/workflow.js';
import {
  MemoryEmailSender,
  MemoryPushSender,
  createNativePushEnabled,
  createPushGone,
  createPushTargetLoader,
  createSesEmailSender,
  createSqsQueue,
  createNativeSenders,
  createWebPushSender,
  lazyPushTransport,
  loadVapid,
  parseAllowList,
  pushRouter,
  restrictEmailSender,
  restrictPushTargets,
  type PushSender,
  type EventDeps,
  type NotifyDeps,
  type QueueLike,
} from '../notify/index.js';
import { createS3AuditSink } from '../audit/s3-sink.js';
import { createS3AudioStore, registerPractice, type VoiceDeps } from '../practice/index.js';
import { createLambdaExtractor, createS3ResumeReader } from '../resume/ports.js';
import {
  createDevResumeReader,
  createDevScanStore,
  createLocalExtractor,
  devObjects,
} from './dev-objects.js';
import { registerResumeImport, registerResumeImportPurge } from '../resume/index.js';
import { registerGhostTimer } from '../workflows/ghost.js';
import { registerReadyReminder } from '../workflows/ready-reminder.js';
import {
  buildConsent,
  buildModels,
  kmsFor,
  localOnly,
  s3Client,
  WorkerCompositionError,
  type WorkerCtx,
} from './boot-context.js';
import type { WorkerWiring } from './compose.js';
import { workerGroupEnabled } from './config.js';

/** The Question Intent Library matcher: lexicon, trigram exemplars, then the model (S0 only). */
export function buildQuestionMatcher(gateway: Gateway): QuestionMatcher {
  return createMatcher({
    taxonomy: TAXONOMY,
    index: createTrigramIndex(taxonomyExemplars(TAXONOMY)),
    // Form question labels are public (S0), so the classifier call carries no user.
    model: createGatewayClassifier(gateway, { userId: null }),
  });
}

/** Outreach needs the platform contact keys; dev and test get a per-process key. */
function contactKeys(ctx: WorkerCtx) {
  if (ctx.cfg.CONTACT_KEYS !== undefined) return ctx.cfg.CONTACT_KEYS;
  localOnly(ctx, 'an ephemeral contact key', 'ephemeral-contact-key');
  return [{ version: 1, key: new Uint8Array(randomBytes(32)) }];
}

function outreachUserAgent(ctx: WorkerCtx): string {
  return (
    ctx.cfg.OUTREACH_USER_AGENT ??
    `Autopilot/1.0 (+${new URL('/about/outreach', ctx.cfg.WEB_ORIGIN).href})`
  );
}

/** T-602: Transcribe and the audio store when the buckets and the objects key are set. */
function buildVoice(ctx: WorkerCtx): VoiceDeps | undefined {
  const { cfg } = ctx;
  if (!workerGroupEnabled(cfg, 'storage') || cfg.KMS_OBJECTS_KEY_ID === undefined) {
    ctx.disabled.push('voice.practice');
    return undefined;
  }
  const s3 = s3Client(ctx);
  const clean = cfg.S3_DOCUMENTS_BUCKET ?? '';
  return {
    data: ctx.data,
    stt: createAwsTranscribeAdapter({
      ...ctx.region,
      s3,
      outputBucket: clean,
      kmsKeyId: cfg.KMS_OBJECTS_KEY_ID,
      consent: buildConsent(ctx),
    }),
    audio: createS3AudioStore({
      client: s3,
      quarantineBucket: cfg.S3_QUARANTINE_BUCKET ?? '',
      cleanBucket: clean,
    }),
    cleanBucket: clean,
    // Same preconditions as the API's voice_practice guard, read again at send time.
    voiceAllowed: (userId) =>
      freshChecksGuard(
        (name) => ctx.data.withUserTx(userId, (tx) => readSystemCheck(tx, name)),
        VOICE_PRACTICE_CHECKS,
      )(),
  };
}

/**
 * T-716: the upload scan. Needs the buckets and a scanner. Outside dev and test a missing clamd
 * leaves `files.scan` unhandled, so uploads stay pending and nothing is promoted (fail closed,
 * AC 3); dev and test fall back to the EICAR-only scanner.
 */
function buildFilesScan(ctx: WorkerCtx) {
  const { cfg } = ctx;
  const dev = devObjects(ctx);
  if (dev !== undefined) {
    localOnly(ctx, 'the EICAR-only scanner', 'eicar-scanner');
    return registerFilesScan({
      data: ctx.data,
      scanner: createEicarScanner(),
      store: createDevScanStore(dev),
      limit: createLimiter(4),
    });
  }
  if (!workerGroupEnabled(cfg, 'storage')) {
    ctx.disabled.push('files.scan');
    return undefined;
  }
  let scanner: Scanner;
  if (cfg.CLAMD_HOST !== undefined && cfg.CLAMD_PORT !== undefined) {
    scanner = clamdScanner({ host: cfg.CLAMD_HOST, port: cfg.CLAMD_PORT });
    const stopMonitor = startSignatureMonitor(scanner, undefined, () => {
      ctx.log.warn('clamd VERSION reply has no date', { event: 'scanner.signature_unreadable' });
    });
    ctx.closers.push(() => {
      stopMonitor();
      return Promise.resolve();
    });
  } else if (isLocalEnv(cfg.ENV)) {
    localOnly(ctx, 'the EICAR-only scanner', 'eicar-scanner');
    scanner = createEicarScanner();
  } else {
    ctx.disabled.push('files.scan');
    return undefined;
  }
  return registerFilesScan({
    data: ctx.data,
    scanner,
    store: createS3ScanStore({
      client: s3Client(ctx),
      quarantineBucket: cfg.S3_QUARANTINE_BUCKET ?? '',
      cleanBucket: cfg.S3_DOCUMENTS_BUCKET ?? '',
      ...(cfg.KMS_OBJECTS_KEY_ID === undefined ? {} : { kmsKeyId: cfg.KMS_OBJECTS_KEY_ID }),
    }),
    limit: createLimiter(4),
  });
}

/** T-508: plan sync from Stripe, the nightly reconcile and the hourly meter report. */
function buildBilling(ctx: WorkerCtx) {
  const { cfg } = ctx;
  if (!workerGroupEnabled(cfg, 'stripe')) {
    ctx.disabled.push('billing.sync', 'billing.reconcile', 'billing.meter_report');
    return undefined;
  }
  const stripe = createStripeAdapter({ secretKey: cfg.STRIPE_SECRET_KEY ?? '' });
  const hooks = billingSignalHooks(ctx.log);
  const sync = registerBillingSync({
    data: ctx.data,
    stripe,
    fingerprintKeys: cfg.STRIPE_BILLING_HMAC_KEYS ?? [],
  });
  return {
    sync,
    jobs: {
      // T-803: the three signals the jobs raise are logged and counted, not dropped.
      reconcile: {
        data: ctx.data,
        workflow: sync,
        stripe,
        onStale: hooks.onStale,
        onDuplicateCustomers: hooks.onDuplicateCustomers,
      },
      meter: { data: ctx.data, stripe, onExpired: hooks.onExpired },
    },
  };
}

/** IAM over TLS (ElastiCache); a plain local Valkey only in dev and test (config checks the url). */
function connectCrawlStore(ctx: WorkerCtx) {
  const { cfg } = ctx;
  const url = cfg.CRAWL_KV_URL ?? '';
  const keySecret = cfg.CRAWL_KV_KEY_SECRET ?? '';
  if (!url.startsWith('rediss://')) {
    localOnly(ctx, 'a local crawl store without IAM', 'local-crawl-store');
    return Promise.resolve(createValkeyKv({ url, keySecret, keyPrefix: CRAWL_KEY_PREFIX }));
  }
  const user = cfg.CRAWL_KV_USER ?? '';
  return createValkeyKvWithIam({
    url,
    keySecret,
    keyPrefix: CRAWL_KEY_PREFIX,
    username: user,
    token: iamTokenProvider({
      cacheName: cfg.CRAWL_KV_CACHE_NAME ?? '',
      userId: user,
      region: cfg.AWS_REGION ?? '',
    }),
  });
}

/**
 * T-953: the weekly terms watcher. Its fetcher names a contact page on our domain like the
 * crawler's, so a plain-http dev origin has none and the job is left off there.
 */
function termsWatchWiring(ctx: WorkerCtx): Pick<WorkerWiring, 'termsWatch'> {
  if (new URL(ctx.cfg.WEB_ORIGIN).protocol !== 'https:') {
    ctx.disabled.push('terms.watch');
    return {};
  }
  return {
    termsWatch: {
      fetcher: createTermsFetcher({ userAgent: crawlerUserAgent(ctx.cfg.WEB_ORIGIN) }),
      log: ctx.log,
    },
  };
}

/**
 * T-301/T-714: board crawling on the shared per-host budget. Off without the crawl store: N tasks
 * on per-process budgets would multiply the load on each ATS host (AB-04), so it never falls back.
 */
function buildDiscovery(ctx: WorkerCtx): WorkerWiring['discovery'] {
  const { cfg } = ctx;
  const fixture = cfg.FIXTURE_NETWORK_ORIGIN;
  if (fixture !== undefined && !workerGroupEnabled(cfg, 'crawl')) {
    // T-728 D6 and review condition 6: on the fixture network only (dev/test, loopback, a fixed
    // host list), so a per-process budget cannot add load to any real ATS host (AB-04). With a
    // crawl store configured, the shared budget below is used as everywhere else.
    localOnly(ctx, 'discovery on the fixture network', 'fixture-discovery');
    return {
      // The fixture network serves only the ATS fixtures: no aggregator reader runs there.
      registry: boardConnectors(),
      runtime: createWorkerDiscoveryRuntime({
        userAgent: crawlerUserAgent(`https://${new URL(cfg.WEB_ORIGIN).host}`),
        budgetStore: new MemoryKv(),
        transport: fixtureTransport(fixture),
        resolve: fixtureResolver,
        log: ctx.log,
      }),
      onLeaseLost: () => {
        ctx.log.warn('crawl lease lost', { event: METRIC_EVENTS.crawlLeaseLost });
      },
      onPauseEvent: (e) => {
        ctx.log.warn(e.kind === 'paused' ? 'crawl board paused' : 'crawl board resumed', {
          event: e.kind === 'paused' ? METRIC_EVENTS.crawlPaused : METRIC_EVENTS.crawlResumed,
          lane: e.lane,
          ...(e.kind === 'paused' ? { outcome: e.hostWide ? `${e.reason}:host` : e.reason } : {}),
        });
      },
    };
  }
  // The crawler names an https contact page on our domain (T-301 honest user agent); a plain-http
  // dev origin has none, so dev crawls only with an https WEB_ORIGIN.
  if (!workerGroupEnabled(cfg, 'crawl') || new URL(cfg.WEB_ORIGIN).protocol !== 'https:') {
    ctx.disabled.push('discovery.crawl', 'discovery.registry_health');
    return undefined;
  }
  const crawl = deferredCrawlStore(connectCrawlStore(ctx));
  ctx.closers.push(() => crawl.close());
  return {
    registry: discoveryConnectors(),
    runtime: createWorkerDiscoveryRuntime({
      userAgent: crawlerUserAgent(cfg.WEB_ORIGIN),
      hostOverrides: aggregatorHostPolicies(),
      budgetStore: crawl.store,
      log: ctx.log,
    }),
    onLeaseLost: () => {
      ctx.log.warn('crawl lease lost', { event: METRIC_EVENTS.crawlLeaseLost });
    },
    onPauseEvent: (e) => {
      ctx.log.warn(e.kind === 'paused' ? 'crawl board paused' : 'crawl board resumed', {
        event: e.kind === 'paused' ? METRIC_EVENTS.crawlPaused : METRIC_EVENTS.crawlResumed,
        lane: e.lane,
        ...(e.kind === 'paused' ? { outcome: e.hostWide ? `${e.reason}:host` : e.reason } : {}),
      });
    },
  };
}

/** APNs and FCM senders (T-934): real only where their credentials are configured; the HTTP/2 session closes with the worker. */
function buildNativeSenders(
  ctx: WorkerCtx,
  secrets: Parameters<typeof createNativeSenders>[0]['secrets'],
) {
  const native = createNativeSenders({
    deployed: !isLocalEnv(ctx.cfg.ENV),
    secrets,
    apnsSecretId: ctx.cfg.NOTIFY_APNS_SECRET_ID,
    fcm: {
      projectId: ctx.cfg.NOTIFY_FCM_PROJECT_ID,
      audience: ctx.cfg.NOTIFY_FCM_AUDIENCE,
      serviceAccount: ctx.cfg.NOTIFY_FCM_SERVICE_ACCOUNT,
      region: ctx.cfg.AWS_REGION ?? '',
      // The SDK's own provider chain (the ECS task role); no network call until a send needs it.
      credentials: () => new SecretsManagerClient(ctx.region).config.credentials(),
    },
    warn: (provider) => {
      ctx.log.warn('native push is off for a provider', {
        event: 'notify.native_push_off',
        component: provider,
      });
    },
  });
  ctx.closers.push(() => {
    native.close();
    return Promise.resolve();
  });
  return native;
}

/** The providers that are on, by name, for the push router. */
function nativeRoutes(native: { apns?: PushSender; fcm?: PushSender }): {
  apns?: PushSender;
  fcm?: PushSender;
} {
  return {
    ...(native.apns === undefined ? {} : { apns: native.apns }),
    ...(native.fcm === undefined ? {} : { fcm: native.fcm }),
  };
}

/**
 * T-509 and T-717. With the whole notify group set (the notify key, K_notify, the SES sender and
 * configuration set, the events queue and the VAPID secret id), mail goes through SES and push
 * through web-push, and the bounce queue is drained into the suppression list. Without it, dev and
 * test deliver to memory, and anywhere else the notify topics stay unhandled (the outbox keeps the
 * rows), so nothing is ever sent through a stand-in.
 */
function buildNotify(
  ctx: WorkerCtx,
): { notify: NotifyDeps; events?: { deps: EventDeps; queue: QueueLike } } | undefined {
  const { cfg } = ctx;
  if (!workerGroupEnabled(cfg, 'notify')) {
    // No events queue, so the bounce poller is off by name (scheduler.disabled, not unwired).
    ctx.disabled.push('notify.ses_events');
    if (!isLocalEnv(cfg.ENV)) {
      ctx.disabled.push('notify.*');
      return undefined;
    }
    localOnly(ctx, 'in-memory notification senders', 'memory-notify-senders');
    return {
      notify: { data: ctx.data, email: new MemoryEmailSender(), push: new MemoryPushSender() },
    };
  }
  const keys = cfg.NOTIFY_KEYS ?? [];
  const { kms, keyId } = kmsFor(ctx, cfg.KMS_NOTIFY_KEY_ID, 'push subscriptions', 'notify');
  const secrets = ctx.clients.secrets ?? new SecretsManagerClient(ctx.region);
  const vapidId = cfg.NOTIFY_VAPID_SECRET_ID ?? '';
  const count = (name: string): void => {
    ctx.log.info('notify counter', { event: name });
  };
  // Outside prod only test recipients get anything (empty lists refuse everyone).
  const restricted = cfg.ENV !== 'prod';
  const allow = parseAllowList(cfg.NOTIFY_ALLOW_EMAILS, cfg.NOTIFY_ALLOW_USER_IDS);
  const ses = createSesEmailSender({
    client: ctx.clients.ses ?? new SESv2Client(ctx.region),
    from: cfg.SES_FROM_ADDRESS ?? '',
    configurationSet: cfg.SES_CONFIGURATION_SET ?? '',
    appOrigin: new URL(cfg.WEB_ORIGIN).origin,
    onMetric: count,
  });
  const native = buildNativeSenders(ctx, secrets);
  const targets = createPushTargetLoader({
    data: ctx.data,
    kms,
    notifyKeyId: keyId,
    onSkipped: () => {
      count('notify.push.skipped');
    },
  });
  const notify: NotifyDeps = {
    data: ctx.data,
    email: restricted ? restrictEmailSender(ses, allow, count) : ses,
    push: pushRouter(
      {
        webpush: createWebPushSender(lazyPushTransport(() => loadVapid(secrets, vapidId))),
        ...nativeRoutes(native),
      },
      createNativePushEnabled(ctx.data),
    ),
    pushTargets: restricted ? restrictPushTargets(targets, allow, count) : targets,
    pushGone: createPushGone(ctx.data),
    notifyKeys: keys,
    log: ctx.log,
  };
  const sqs = ctx.clients.sqs ?? new SQSClient(ctx.region);
  const queue = createSqsQueue(sqs, cfg.NOTIFY_EVENTS_QUEUE_URL ?? '');
  return { notify, events: { deps: { data: ctx.data, keys, onMetric: count }, queue } };
}

/**
 * T-203 resume import. Runs only with the clean bucket, the sandbox Lambda and the import key
 * (ADR-0026 amendment: per-import staging keys, never a user DEK). Without them it fails closed:
 * the import ends at extraction with a code the user sees, and no file is read.
 */
function buildResumeImport(ctx: WorkerCtx, gateway: Gateway) {
  const { cfg } = ctx;
  const dev = devObjects(ctx);
  if (cfg.RESUME_EXTRACT_LOCAL !== undefined && dev !== undefined) {
    localOnly(ctx, 'the local resume extractor', 'local-resume-extractor');
    const { kms, keyId } = kmsFor(ctx, cfg.KMS_IMPORT_KEY_ID, 'resume import keys', 'import');
    const keys = new ImportKeyService(kms, keyId);
    return registerResumeImport({
      data: ctx.data,
      importKeys: {
        create: (userId, importId) => keys.create(userId, importId),
        open: (userId, importId, wrapped) => keys.open(userId, importId, wrapped),
      },
      readFile: createDevResumeReader(dev),
      extract: createLocalExtractor(),
      gateway,
    });
  }
  const fn = cfg.RESUME_EXTRACT_FUNCTION;
  if (fn === undefined || !workerGroupEnabled(cfg, 'storage')) {
    ctx.disabled.push('workflow.resume_import'); // needs the clean bucket and the sandbox Lambda
    const refuse = () =>
      Promise.reject(new WorkerCompositionError('resume import is not configured'));
    return registerResumeImport({
      data: ctx.data,
      importKeys: { create: refuse, open: refuse },
      readFile: () => Promise.resolve(new Uint8Array()),
      extract: () => Promise.resolve({ ok: false, error: 'extraction_failed' }),
      gateway,
    });
  }
  const { kms, keyId } = kmsFor(ctx, cfg.KMS_IMPORT_KEY_ID, 'resume import keys', 'import');
  const keys = new ImportKeyService(kms, keyId);
  return registerResumeImport({
    data: ctx.data,
    importKeys: {
      create: (userId, importId) => keys.create(userId, importId),
      open: (userId, importId, wrapped) => keys.open(userId, importId, wrapped),
    },
    readFile: createS3ResumeReader(s3Client(ctx), cfg.S3_DOCUMENTS_BUCKET ?? ''),
    extract: createLambdaExtractor(ctx.clients.lambda ?? new LambdaClient(ctx.region), fn),
    gateway,
  });
}

/** The audit export (CO-20): wired only with its bucket and key; otherwise disabled by name. */
function buildAuditExport(ctx: WorkerCtx): WorkerWiring['auditExport'] {
  const { cfg } = ctx;
  if (!workerGroupEnabled(cfg, 'auditExport')) {
    ctx.disabled.push('audit.export', 'audit.export_reconcile');
    return undefined;
  }
  return {
    data: ctx.data,
    log: ctx.log,
    sink: createS3AuditSink({
      client: s3Client(ctx),
      bucket: cfg.AUDIT_EXPORT_BUCKET as string,
      kmsKeyArn: cfg.KMS_AUDIT_EXPORT_KEY_ID as string,
    }),
  };
}

export function buildGeneral(ctx: WorkerCtx): WorkerWiring {
  // workflow.submit is in UNCONSUMED_TOPICS (T-409): no ECS runner launcher or autoAvailable yet.
  const { gateway, embedder } = buildModels(ctx);
  const { data } = ctx;
  // Batch enrichment is off unless ENRICH_BATCH=1; off means disabled by name, not left unwired.
  if (ctx.cfg.ENRICH_BATCH !== '1') ctx.disabled.push('discovery.enrich_batch');
  const auditExport = buildAuditExport(ctx);
  const voice = buildVoice(ctx);
  const filesScan = buildFilesScan(ctx);
  const billing = buildBilling(ctx);
  const discovery = buildDiscovery(ctx);
  const built = buildNotify(ctx);
  return {
    data,
    workflows: {
      resumeImport: buildResumeImport(ctx, gateway),
      resumeImportPurge: registerResumeImportPurge({ data }),
      matchProfile: registerMatchProfile({ data, embedder, gateway }),
      draft: registerDraftWorkflow({ data, gateway }),
      prepareAnswers: registerPrepareAnswers({
        data,
        gateway,
        matcher: buildQuestionMatcher(gateway),
      }),
      agentRun: registerAgentRun({
        data,
        outreach: {
          gateway,
          contactKeys: contactKeys(ctx),
          userAgent: outreachUserAgent(ctx),
          optOutUrl: new URL('/opt-out', ctx.cfg.WEB_ORIGIN).href,
          record: createOutreachRecord({ db: data, logger: ctx.log }),
        },
      }),
      prepPack: registerPrepPack({ data, gateway }),
      practice: registerPractice({ data, gateway, ...(voice ? { voice } : {}) }),
      ghostTimer: registerGhostTimer(data),
      readyReminder: registerReadyReminder(data),
      ...(filesScan ? { filesScan } : {}),
      ...(billing ? { billingSync: billing.sync } : {}),
    },
    ...(built ? { notify: built.notify } : {}),
    ...(built?.events ? { notifyEvents: built.events } : {}),
    // Scheduled work (T-703 part 2).
    ...(discovery ? { discovery } : {}),
    closedJobSweep: true,
    intentSeed: true,
    ...termsWatchWiring(ctx),
    enrich: {
      data,
      gateway,
      ...(ctx.cfg.ENRICH_COMBINED_ROUTE === '1' ? { combinedRoute: true } : {}),
      pacing: { limits: DEFAULT_LIMITS, log: ctx.log },
    },
    // T-713 part 3b: off unless ENRICH_BATCH=1; the job is then registered with its 15-minute cadence.
    ...(ctx.cfg.ENRICH_BATCH === '1' ? { enrichBatch: { data, gateway } } : {}),
    embed: { data, embedder },
    dedupe: true,
    // T-705: the fan-out writes workflow.match_profile rows, consumed by this role's match workflow.
    matchFanout: {
      data,
      userLimitMicros: DEFAULT_LIMITS.userDailyMicros,
      onSummary: (s) => {
        ctx.log.info('match fan-out', {
          event: 'match.fanout',
          count: s.batches,
          enqueued: s.enqueued,
          skippedInactive: s.skippedInactive,
          skippedBudget: s.skippedBudget,
        });
      },
    },
    // T-718: the database gauges, read once a minute.
    opsSnapshot: { data },
    ...(auditExport ? { auditExport } : {}),
    ...(billing ? { billingJobs: billing.jobs } : {}),
  };
}
