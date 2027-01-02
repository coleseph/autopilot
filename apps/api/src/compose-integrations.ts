/**
 * Integration builders for the API composition root (T-701): Gmail, Stripe, practice and the Auto
 * runner's file reader. Split from compose.ts only for size; compose.ts is the entry.
 */
import { createStripeAdapter } from '@autopilot/billing';
import {
  freshChecksGuard,
  VOICE_PRACTICE_CHECKS,
  withFlagGuards,
  type FlagEvaluator,
} from '@autopilot/config';
import { CredentialCipher, type UserKeyring } from '@autopilot/crypto';
import {
  anySwitchOn,
  readSystemCheck,
  sendRouteAllows,
  type SendAts,
  type Tx,
} from '@autopilot/db';
import {
  createGmailApi,
  createGmailConnectService,
  createGoogleJwks,
  createGoogleOAuth,
  type GmailConnectService,
} from '@autopilot/inbox';
import { loadInterviewPacks } from '@autopilot/intents';
import { ashby, greenhouse, lever } from '@autopilot/ats-adapters';
import { sendPressDeps } from './applications/send-press-wiring.js';
import { createApplicationsService } from './applications/service.js';
import type { ApplicationsService } from './applications/types.js';
import { createAutoAttemptService } from './auto-attempt/service.js';
import type { AttachedFile, AutoAttemptService } from './auto-attempt/types.js';
import type { Database, UserTx } from './deps.js';
import { createExtensionSendService } from './extension-send/service.js';
import type { ExtensionSendService } from './extension-send/types.js';
import type { KvStore } from '@autopilot/kv';
import { createBillingService } from './billing/service.js';
import type { BillingService } from './billing/types.js';
import { createStripeWebhook } from './billing/webhook.js';
import { CompositionError, type Ctx, type Keys } from './compose-context.js';
import { groupEnabled, isLocal } from './config.js';
import type { FilesRepo, ObjectStore } from './files/ports.js';
import type { FilesService } from './files/service.js';
import { unconfiguredGmail } from './inbox/unconfigured.js';
import { createPracticeService } from './practice/service.js';

/** T-504: consent and push intake. The API can seal a Gmail token, never open one. */
export function buildGmail(ctx: Ctx, keys: Keys, kv: KvStore): GmailConnectService {
  const { cfg } = ctx;
  if (!groupEnabled(cfg, 'gmail')) return unconfiguredGmail;
  if (keys.credentialsKeyId === undefined)
    throw new CompositionError('KMS_CREDENTIALS_KEY_ID is required');
  const sealer = new CredentialCipher(keys.kms, keys.credentialsKeyId);
  return createGmailConnectService({
    data: ctx.data,
    oauth: createGoogleOAuth(ctx.fetch, {
      clientId: cfg.GOOGLE_OAUTH_CLIENT_ID ?? '',
      clientSecret: cfg.GOOGLE_OAUTH_CLIENT_SECRET ?? '',
      redirectUri: cfg.GMAIL_REDIRECT_URI ?? '',
    }),
    gmail: createGmailApi(ctx.fetch),
    sealer: { encrypt: (ref, value) => sealer.encrypt(ref, value) },
    states: {
      put: (key, value, ttlSeconds) => kv.set(key, value, ttlSeconds),
      take: (key) => kv.take(key),
    },
    push: {
      audience: cfg.GMAIL_PUSH_AUDIENCE ?? '',
      serviceAccountEmail: cfg.GMAIL_PUSH_SERVICE_ACCOUNT ?? '',
      subscription: cfg.GMAIL_PUSH_SUBSCRIPTION ?? '',
    },
    jwks: createGoogleJwks(ctx.fetch),
    // T-926: the phone's connect flow shares the KV store and sends the app to the web hand-off.
    ...(cfg.GMAIL_MOBILE_CONNECT === 'on'
      ? { mobile: { store: kv, appOrigin: new URL(cfg.WEB_ORIGIN).origin } }
      : {}),
    logger: ctx.obs,
  });
}

/** T-508: Stripe when configured; otherwise checkout and portal answer 503 and webhooks 404. */
export function buildBilling(ctx: Ctx): BillingService {
  const { cfg, data, logger } = ctx;
  if (!groupEnabled(cfg, 'stripe')) return createBillingService();
  return createBillingService({
    webhook: createStripeWebhook({
      data,
      secrets: cfg.STRIPE_WEBHOOK_SECRETS ?? [],
      livemode: cfg.ENV === 'prod',
      logger,
    }),
    checkout: {
      data,
      stripe: createStripeAdapter({ secretKey: cfg.STRIPE_SECRET_KEY ?? '' }),
      webOrigin: cfg.WEB_ORIGIN,
      ...(cfg.STRIPE_PORTAL_CONFIG_MOBILE === undefined
        ? {}
        : { portalConfigMobile: cfg.STRIPE_PORTAL_CONFIG_MOBILE }),
      logger,
    },
  });
}

/** T-602: practice questions and the guarded voice flag (off unless both checks are fresh). */
export function buildPractice(ctx: Ctx, flags: FlagEvaluator) {
  const common = loadInterviewPacks().find((p) => p.family === '_common');
  if (common === undefined) throw new CompositionError('interview packs: _common is missing');
  const voiceEnabled = (userId: string) =>
    withFlagGuards(flags, {
      voice_practice: freshChecksGuard(
        (name) => ctx.data.withUserTx(userId, (tx) => readSystemCheck(tx, name)),
        VOICE_PRACTICE_CHECKS,
      ),
    }).isEnabled('voice_practice', userId);
  return createPracticeService({
    common: common.questions.map((q) => ({ id: q.id, text: q.text })),
    voiceEnabled,
  });
}

/** A clean resume the user owns, decrypted when stored under their DEK; null otherwise. */
function attachedFileReader(
  repo: FilesRepo,
  store: ObjectStore,
  files: FilesService,
  keyring: UserKeyring,
) {
  return async (userId: string, fileId: string): Promise<AttachedFile | null> => {
    const row = await repo.get(userId, fileId);
    if (row?.userId !== userId || row.scanStatus !== 'clean') return null;
    const bytes = row.dekEncrypted
      ? await files.getServerObject(userId, fileId, await keyring.get(userId))
      : await store.get('clean', row.objectKey);
    if (bytes === null) return null;
    return {
      bytes,
      name: row.originalFilename ?? 'resume',
      mimeType: row.mimeSniffed ?? 'application/octet-stream',
    };
  };
}

/**
 * T-409: the Auto runner's attempt API, and T-957: the paired browser's send steps. A live target
 * sends only where the T-959 switch for its system and that channel's own route allows this user;
 * the `auto_runner` flag gates fixture targets only.
 */
export function buildAutoSends(
  ctx: Ctx,
  d: {
    db: Database;
    keyring: UserKeyring;
    filesRepo: FilesRepo;
    store: ObjectStore;
    files: FilesService;
    flags: FlagEvaluator;
    autoKilled: (tx: UserTx) => Promise<boolean>;
  },
): { readonly autoAttempt: AutoAttemptService; readonly extensionSend: ExtensionSendService } {
  const shared = {
    db: d.db,
    keys: d.keyring,
    adapters: [greenhouse, lever, ashby],
    readFile: attachedFileReader(d.filesRepo, d.store, d.files, d.keyring),
    autoAvailable: (userId: string) => d.flags.isEnabled('auto_runner', userId),
    autoKilled: d.autoKilled,
    allowFixtureHosts: isLocal(ctx.cfg.ENV),
  };
  const route =
    (channel: 'runner' | 'extension') =>
    (tx: UserTx, ats: SendAts): ReturnType<typeof sendRouteAllows> =>
      sendRouteAllows(tx as Tx, ats, channel);
  return {
    autoAttempt: createAutoAttemptService({ ...shared, sendRouteAllows: route('runner') }),
    extensionSend: createExtensionSendService({ ...shared, sendRouteAllows: route('extension') }),
  };
}

/** The global `auto.kill` switch (T-510), read in the caller's transaction; a throw counts as on. */
export const autoKillReader = (tx: UserTx): Promise<boolean> =>
  anySwitchOn(tx as Tx, ['auto.kill']);

/** The applications routes: review, the Send press and "I sent it myself". */
export function buildApplications(
  ctx: Ctx,
  own: { readonly db: Database; readonly keys: UserKeyring },
  autoKilled: (tx: UserTx) => Promise<boolean>,
): ApplicationsService {
  const local = isLocal(ctx.cfg.ENV);
  return createApplicationsService(
    {
      adapters: [greenhouse, lever, ashby],
      allowFixtureHosts: local,
      sendPress: sendPressDeps(autoKilled, local),
      selfSent: own,
    },
    own,
  );
}
