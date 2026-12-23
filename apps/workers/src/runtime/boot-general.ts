/**
 * The general role's wiring (T-701 part 1b, ADR-0026): every workflow that parses hostile input or
 * calls a model. Its task role has no data-key statement, so nothing here may unwrap a user DEK.
 */
import { createStripeAdapter } from '@autopilot/billing';
import { freshChecksGuard, VOICE_PRACTICE_CHECKS, isLocalEnv } from '@autopilot/config';
import { CredentialCipher } from '@autopilot/crypto';
import { readSystemCheck } from '@autopilot/db';
import {
  createGatewayEmailModel,
  createGmailApi,
  createGmailWorker,
  createGoogleOAuth,
  type GmailWorker,
} from '@autopilot/inbox';
import {
  createGatewayClassifier,
  createMatcher,
  createTrigramIndex,
  TAXONOMY,
  taxonomyExemplars,
} from '@autopilot/intents';
import type { Gateway } from '@autopilot/llm-gateway';
import { clamdScanner, createEicarScanner, type Scanner } from '@autopilot/files';
import { createAwsTranscribeAdapter } from '@autopilot/speech';
import { randomBytes } from 'node:crypto';
import { registerAgentRun } from '../agents/workflow.js';
import { createOutreachRecord } from '../agents/service-deps.js';
import { createLimiter, createS3ScanStore, registerFilesScan } from '../files/index.js';
import { registerPrepareAnswers } from '../answers/workflow.js';
import type { QuestionMatcher } from '../apply/fields.js';
import { registerBillingSync } from '../billing/sync.js';
import { registerPrepPack } from '../coach/workflow.js';
import { registerMatchProfile } from '../match/workflow.js';
import { MemoryEmailSender, MemoryPushSender, type NotifyDeps } from '../notify/index.js';
import { createS3AudioStore, registerPractice, type VoiceDeps } from '../practice/index.js';
import { registerResumeImport } from '../resume/index.js';
import { registerGhostTimer } from '../workflows/ghost.js';
import {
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

/** T-504: mailbox sync and triage. Opens sealed refresh tokens with the credentials key. */
function buildGmail(ctx: WorkerCtx, gateway: Gateway): GmailWorker | undefined {
  const { cfg } = ctx;
  if (!workerGroupEnabled(cfg, 'gmail')) {
    ctx.disabled.push('gmail.*');
    return undefined;
  }
  const { kms, keyId } = kmsFor(
    ctx,
    cfg.KMS_CREDENTIALS_KEY_ID,
    'Gmail credentials',
    'credentials',
  );
  return createGmailWorker({
    data: ctx.data,
    oauth: createGoogleOAuth(ctx.fetch, {
      clientId: cfg.GOOGLE_OAUTH_CLIENT_ID ?? '',
      clientSecret: cfg.GOOGLE_OAUTH_CLIENT_SECRET ?? '',
      redirectUri: cfg.GMAIL_REDIRECT_URI ?? '',
    }),
    gmail: createGmailApi(ctx.fetch),
    opener: new CredentialCipher(kms, keyId),
    topicName: cfg.GMAIL_PUSH_TOPIC ?? '',
    model: (userId) => createGatewayEmailModel(gateway, userId),
    logger: ctx.log,
  });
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
  if (!workerGroupEnabled(cfg, 'storage')) {
    ctx.disabled.push('files.scan');
    return undefined;
  }
  let scanner: Scanner;
  if (cfg.CLAMD_HOST !== undefined && cfg.CLAMD_PORT !== undefined) {
    scanner = clamdScanner({ host: cfg.CLAMD_HOST, port: cfg.CLAMD_PORT });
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

/** T-508: plan sync from Stripe. */
function buildBillingSync(ctx: WorkerCtx) {
  const { cfg } = ctx;
  if (!workerGroupEnabled(cfg, 'stripe')) {
    ctx.disabled.push('billing.sync');
    return undefined;
  }
  return registerBillingSync({
    data: ctx.data,
    stripe: createStripeAdapter({ secretKey: cfg.STRIPE_SECRET_KEY ?? '' }),
    fingerprintKeys: cfg.STRIPE_BILLING_HMAC_KEYS ?? [],
  });
}

/** T-509: dev and test deliver to memory; the real senders are T-717. */
function buildNotify(ctx: WorkerCtx): NotifyDeps | undefined {
  if (!isLocalEnv(ctx.cfg.ENV)) {
    ctx.disabled.push('notify.*'); // the real senders are T-717
    return undefined;
  }
  localOnly(ctx, 'in-memory notification senders', 'memory-notify-senders');
  return { data: ctx.data, email: new MemoryEmailSender(), push: new MemoryPushSender() };
}

/**
 * T-203: refused until the import key exists (watchdog decision, option b). The general role cannot
 * unwrap user DEKs, so the import fails at extraction with a code the user sees, and no file is read.
 */
function failClosedResumeImport(ctx: WorkerCtx, gateway: Gateway) {
  ctx.disabled.push('workflow.resume_import'); // fails closed until the import key
  return registerResumeImport({
    data: ctx.data,
    keys: {
      get: () => Promise.reject(new WorkerCompositionError('resume import has no key yet')),
    },
    readFile: () => Promise.resolve(new Uint8Array()),
    extract: () => Promise.resolve({ ok: false, error: 'extraction_failed' }),
    gateway,
  });
}

export function buildGeneral(ctx: WorkerCtx): WorkerWiring {
  // workflow.submit is in UNCONSUMED_TOPICS (T-409): no ECS runner launcher or autoAvailable yet.
  const { gateway, embedder } = buildModels(ctx);
  const { data } = ctx;
  const voice = buildVoice(ctx);
  const filesScan = buildFilesScan(ctx);
  const billingSync = buildBillingSync(ctx);
  const notify = buildNotify(ctx);
  const gmail = buildGmail(ctx, gateway);
  return {
    data,
    workflows: {
      resumeImport: failClosedResumeImport(ctx, gateway),
      matchProfile: registerMatchProfile({ data, embedder, gateway }),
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
      ...(filesScan ? { filesScan } : {}),
      ...(billingSync ? { billingSync } : {}),
    },
    ...(notify ? { notify } : {}),
    ...(gmail ? { gmail } : {}),
  };
}
