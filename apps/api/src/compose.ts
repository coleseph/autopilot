/**
 * API composition root (T-701). The only place that turns a validated environment into the real
 * services: database, keys, auth, storage, scanner, integrations. Nothing here reads process.env;
 * everything comes from the BootConfig, and network clients can be injected by tests.
 *
 * Fallbacks for dev and test (each refused outside them, by the config cross-checks and again here):
 * local KMS, in-memory object store, EICAR-only scanner, fake auth provider, ephemeral token
 * signing key and contact key.
 */
import { withFixtureNetwork } from '@autopilot/config';
import { randomBytes } from 'node:crypto';
import { greenhouse, lever, ashby } from '@autopilot/ats-adapters';
import {
  createContactSuppression,
  createTxKillSwitch,
  type ContactKey,
  type KillSwitch,
} from '@autopilot/agents';
import {
  createFlagEvaluator,
  createInMemoryFlagStore,
  type FlagDefinition,
} from '@autopilot/config';
import type { UserKeyring } from '@autopilot/crypto';
import {
  AwsKms,
  ImportKeyService,
  MailCopyReader,
  LocalKms,
  type KeyManagementService,
} from '@autopilot/crypto';
import {
  createDataAccess,
  createWrappedKeyStore,
  poolAuthFromEnv,
  touchLastActive,
  type Tx,
} from '@autopilot/db';
import { createLogger, type LogFields, type Logger as ObsLogger } from '@autopilot/observability';
import { KMSClient } from '@aws-sdk/client-kms';
import { S3Client } from '@aws-sdk/client-s3';
import { createAgentsApiService } from './agents/service.js';
import { createAnswersService } from './answers/service.js';
import { createApplicationsService } from './applications/service.js';
import { createRevealBudget } from './answers/reveal-budget.js';
import { createCopySheetService } from './copy-sheet/service.js';
import {
  autoKillReader,
  buildAutoAttempt,
  buildBilling,
  buildGmail,
  buildPractice,
} from './compose-integrations.js';
import { CompositionError, type ApiClients, type Ctx, type Keys } from './compose-context.js';

import {
  createDbAuditSink,
  createDbExtensionVersionGate,
  createDbMobileVersionGate,
  createDbFloorGate,
  createDbIdentityStore,
  createDbDeviceStore,
  createDbPairingStore,
} from './auth/db-stores.js';
import { DevSignInProvider, FakeProvider } from './auth/fake-provider.js';
import type { KmsSigner } from './auth/kms-signer.js';
import { buildSigner } from './auth/signer-wiring.js';
import { authSecretKeys, deriveCounterSubkeys } from './auth/subkeys.js';
import type { KvStore } from '@autopilot/kv';
import { connectApiKv } from './kv-wiring.js';
import { createPrincipalResolver } from './auth/principal.js';
import type { AuthServices, IdentityStore } from './auth/services.js';
import type { AuthProvider } from './auth/types.js';
import { WorkOsProvider } from './auth/workos.js';
import { groupEnabled, httpConfig, isLocal, type BootConfig } from './config.js';
import type { AppDeps, Database, Logger, UserTx } from './deps.js';
import { createExperienceService } from './experience/service.js';
import { createExtensionService } from './extension/service.js';
import { createDocumentsService } from './applications/documents.js';
import { createDrizzleFilesRepo } from './files/drizzle-repo.js';
import { createMemoryObjectStore } from './files/memory-store.js';
import { createDevDirObjectStore } from './files/dev-dir-store.js';
import type { ObjectStore } from './files/ports.js';
import { createS3Store } from './files/s3-store.js';
import { createFilesService } from './files/service.js';
import { unconfiguredGmail } from './inbox/unconfigured.js';
import { createInterviewsService } from './interviews/service.js';
import { createInsightsService } from './insights/service.js';
import { createNeedsYouService } from './needs-you/service.js';
import { createOnboardingService } from './onboarding/service.js';
import { createNotifyService } from './notify/service.js';
import { createOutreachService } from './outreach/service.js';
import { createPreferencesService } from './preferences/service.js';
import { createAiConsentService } from './ai-consent/service.js';
import { createCompanyPagesService } from './company-pages/service.js';
import { createSendApprovalService } from './send-approval/service.js';
import { catalogAndSearch } from './job-search/wiring.js';
import { createPrivacyService } from './privacy/service.js';
import { createSessionRevoker } from './privacy/session-revoker.js';
import { createEmailReuse, type FingerprintKey } from './abuse/email-reuse.js';
import { createProfilesService } from './profiles/service.js';
import { createQueueService } from './queue/service.js';
import { createJobMailOpenBudget } from './job-mail/budget.js';
import { createJobMailService } from './job-mail/service.js';
import { s3CopyStore } from './job-mail/store.js';
import { createNotificationsService } from './notifications/service.js';
import { createSupportService } from './support/service.js';
import { createVoiceService } from './voice/service.js';
import { SubjectBoundKeyring, subjectBoundKms } from './routing/subject.js';

export { CompositionError, type ApiClients, type Ctx, type Keys };

export interface ComposedApi {
  readonly deps: AppDeps;
  /** Which integrations are live, for the boot log line (names only). */
  readonly integrations: Readonly<Record<string, boolean>>;
  /** Fallbacks in use (dev/test only), for the boot log line. */
  readonly fallbacks: readonly string[];
  /** The exact switch readers handed to the services, so tests can pin them to the database. */
  readonly switches: {
    readonly agents: KillSwitch;
    readonly autoKilled: (tx: UserTx) => Promise<boolean>;
  };
  /** Settles when the shared KV store is connected; main awaits it before listening (T-810). */
  readonly ready: Promise<void>;
  close(): Promise<void>;
}

/** T-111 flag definitions until feature_flags is read from the database: gated features stay off. */
export const DEFAULT_FLAGS: readonly FlagDefinition[] = [
  { key: 'voice_practice', defaultValue: false },
  { key: 'auto_runner', defaultValue: false },
];

/** Adapts the redacting JSON logger (T-105) to the API's (fields, message) port. */
export function apiLogger(log: ObsLogger): Logger {
  // The JSON logger takes literal messages only; the port's callers pass fixed strings too.
  const loose = log as unknown as Record<'error' | 'warn' | 'info', Emit>;
  return {
    error: (obj, msg) => {
      loose.error(msg, obj);
    },
    warn: (obj, msg) => {
      loose.warn(msg, obj);
    },
    info: (obj, msg) => {
      loose.info(msg, obj);
    },
  };
}
type Emit = (msg: string, fields?: LogFields) => void;

export function localOnly(ctx: Ctx, what: string, tag: string): void {
  if (!isLocal(ctx.cfg.ENV)) throw new CompositionError(`${what} is for dev and test only`);
  ctx.fallbacks.push(tag);
}

/** Creates the user's data key right after the users row, so every account has one (T-104). */
function provisioningIdentities(inner: IdentityStore, keyring: UserKeyring): IdentityStore {
  return {
    ...inner,
    async createUser(input) {
      const id = await inner.createUser(input);
      await keyring.provision(id);
      return id;
    },
  };
}

/** T-1015: the readable copies of employers' replies, when their bucket and key are configured. */
function buildCopies(ctx: Ctx, keys: Keys) {
  const { cfg } = ctx;
  if (cfg.JOB_MAIL_COPY_BUCKET === undefined || cfg.KMS_MAIL_COPY_KEY_ID === undefined)
    return undefined;
  const s3 = ctx.clients.s3?.client ?? new S3Client({ ...ctx.region, forcePathStyle: false });
  return {
    store: s3CopyStore(s3, cfg.JOB_MAIL_COPY_BUCKET),
    keys: new MailCopyReader(keys.kms, cfg.KMS_MAIL_COPY_KEY_ID),
  };
}

/** T-104: AWS KMS when a data key is configured; otherwise the in-process emulator. */
function buildKeys(ctx: Ctx): Keys {
  const { cfg } = ctx;
  let kms: KeyManagementService;
  let dataKeyId: string;
  let credentialsKeyId = cfg.KMS_CREDENTIALS_KEY_ID;
  let importKeyId = cfg.KMS_IMPORT_KEY_ID;
  let notifyKeyId = cfg.KMS_NOTIFY_KEY_ID;
  if (cfg.KMS_DATA_KEY_ID !== undefined) {
    kms = ctx.clients.kms ?? new AwsKms(new KMSClient(ctx.region));
    dataKeyId = cfg.KMS_DATA_KEY_ID;
  } else {
    localOnly(ctx, 'local KMS', 'local-kms');
    const local = new LocalKms();
    kms = local;
    // With the dev:stack seed, the workers derive the same keys and can unwrap what the API wrapped.
    const seed = cfg.LOCAL_KMS_SEED;
    dataKeyId = seed === undefined ? local.createKey() : local.deriveKey(seed, 'data');
    credentialsKeyId ??=
      seed === undefined ? local.createKey() : local.deriveKey(seed, 'credentials');
    importKeyId ??= seed === undefined ? local.createKey() : local.deriveKey(seed, 'import');
    notifyKeyId ??= seed === undefined ? local.createKey() : local.deriveKey(seed, 'notify');
  }
  // CO-19: inside a request, a key operation may only name the authenticated subject.
  kms = subjectBoundKms(kms);
  const keyring = new SubjectBoundKeyring({
    kms,
    wrappingKeyId: dataKeyId,
    store: createWrappedKeyStore(ctx.data),
  });
  return { kms, keyring, credentialsKeyId, importKeyId, notifyKeyId };
}

/** T-103. `kv` is the shared store every API task uses (kv-wiring.ts, T-810). */
function buildAuth(ctx: Ctx, keyring: UserKeyring, kv: KvStore, tokens: KmsSigner): AuthServices {
  const { cfg } = ctx;
  let provider: AuthProvider;
  if (cfg.AUTH_PROVIDER === 'workos') {
    provider = new WorkOsProvider({
      apiKey: cfg.WORKOS_API_KEY ?? '',
      clientId: cfg.WORKOS_CLIENT_ID ?? '',
      cookiePassword: cfg.WORKOS_COOKIE_PASSWORD ?? '',
    });
  } else {
    localOnly(ctx, 'the fake auth provider', 'fake-auth');
    provider =
      cfg.AUTH_DEV_EMAIL === undefined
        ? new FakeProvider()
        : new DevSignInProvider(cfg.AUTH_DEV_EMAIL, undefined, cfg.AUTH_DEV_USER_FILE);
  }
  // T-510 CO-25: the raw AUTH_COUNTER_KEY stops here; each use gets its own HKDF subkey.
  const subkeys = deriveCounterSubkeys(cfg.AUTH_COUNTER_KEY);
  return {
    provider,
    kv,
    audit: createDbAuditSink(ctx.data, subkeys.auditIp),
    identities: provisioningIdentities(createDbIdentityStore(ctx.data, cfg), keyring),
    pairings: createDbPairingStore(ctx.data),
    devices: createDbDeviceStore(ctx.data),
    // Bulk revocation floors and the minimum extension version (T-510 CO-8): every deployment
    // reads them, fail closed.
    floors: createDbFloorGate(ctx.data),
    extensionVersion: createDbExtensionVersionGate(ctx.data),
    mobileVersion: createDbMobileVersionGate(ctx.data),
    secrets: {
      grantKey: cfg.AUTH_GRANT_KEY,
      csrfKey: cfg.AUTH_CSRF_KEY,
      contextKey: cfg.AUTH_CONTEXT_KEY,
      refreshPepper: cfg.AUTH_REFRESH_PEPPER,
      ...authSecretKeys(subkeys, cfg.INVITE_CODE_KEY),
    },
    signer: tokens.signer,
    verifierKeys: tokens.keys,
    issuer: new URL(cfg.API_ORIGIN).origin,
    mobileRedirectUris: cfg.MOBILE_REDIRECT_URIS ?? [],
    redirectUri: new URL('/auth/callback', cfg.WEB_ORIGIN).href,
    now: Date.now,
  };
}

/** T-109: S3 and clamd, or the dev stand-ins, and the files service over them. */
function buildStorage(ctx: Ctx) {
  const { cfg } = ctx;
  let store: ObjectStore;
  if (groupEnabled(cfg, 'storage')) {
    const s3 = ctx.clients.s3 ?? {
      // Virtual-hosted style on the regional endpoint: a download URL's host is the bucket's own
      // `<bucket>.s3.<region>.amazonaws.com`, which is not our origin (TM-FIL-03, T-702 design section 15).
      client: new S3Client({ ...ctx.region, forcePathStyle: false }),
    };
    store = createS3Store({
      ...s3,
      buckets: {
        quarantine: cfg.S3_QUARANTINE_BUCKET ?? '',
        clean: cfg.S3_DOCUMENTS_BUCKET ?? '',
      },
    });
  } else if (cfg.DEV_OBJECT_DIR !== undefined && cfg.FIXTURE_NETWORK_ORIGIN !== undefined) {
    // T-728 D4: one directory shared with the workers, so files cross processes as on S3.
    localOnly(ctx, 'the dev object directory', 'dev-object-dir');
    store = createDevDirObjectStore(cfg.ENV, cfg.DEV_OBJECT_DIR, cfg.FIXTURE_NETWORK_ORIGIN);
  } else {
    localOnly(ctx, 'the in-memory object store', 'memory-object-store');
    store = createMemoryObjectStore(cfg.ENV);
  }
  const filesRepo = createDrizzleFilesRepo(ctx.data);
  return { store, filesRepo, files: createFilesService({ repo: filesRepo, store }) };
}

/** T-604: suppression must work wherever outreach does. */
function buildContactKeys(ctx: Ctx): readonly ContactKey[] {
  if (ctx.cfg.CONTACT_KEYS !== undefined) return ctx.cfg.CONTACT_KEYS;
  localOnly(ctx, 'an ephemeral contact key', 'ephemeral-contact-key');
  return [{ version: 1, key: new Uint8Array(randomBytes(32)) }];
}

/** CO-24: K_email_fp. Dev and test without it use a per-process key; the signal is still raised. */
function buildEmailFingerprintKeys(ctx: Ctx): readonly FingerprintKey[] {
  if (ctx.cfg.EMAIL_FINGERPRINT_KEYS !== undefined) return ctx.cfg.EMAIL_FINGERPRINT_KEYS;
  localOnly(ctx, 'an ephemeral email fingerprint key', 'ephemeral-email-fingerprint-key');
  return [{ version: 1, key: new Uint8Array(randomBytes(32)) }];
}

/** T-717: unsubscribe links must work wherever email is sent. Dev and test get a per-process key. */
function buildNotifyKeys(ctx: Ctx) {
  if (ctx.cfg.NOTIFY_KEYS !== undefined) return ctx.cfg.NOTIFY_KEYS;
  localOnly(ctx, 'an ephemeral notify key', 'ephemeral-notify-key');
  return [{ version: 1, key: new Uint8Array(randomBytes(32)) }];
}

function dbAuthEnv(cfg: BootConfig): Record<string, string | undefined> {
  return {
    DB_IAM_AUTH: cfg.DB_IAM_AUTH,
    DB_SSL_CA_FILE: cfg.DB_SSL_CA_FILE,
    AWS_REGION: cfg.AWS_REGION,
  };
}

function context(cfg: BootConfig, clients: ApiClients): Ctx {
  const obs = createLogger({
    service: 'api',
    env: cfg.ENV,
    version: cfg.SERVICE_VERSION,
    level: cfg.LOG_LEVEL,
  });
  const logger = apiLogger(obs);
  const data = createDataAccess({
    connectionString: cfg.DATABASE_URL,
    max: cfg.DB_POOL_MAX,
    acquireTimeoutMs: cfg.DB_ACQUIRE_TIMEOUT_MS,
    applicationName: 'autopilot-api',
    // The API login is not a worker member (T-702): system scopes run as the narrow API role.
    systemRole: 'autopilot_api_system',
    auth: poolAuthFromEnv(dbAuthEnv(cfg)),
    onIdleError: (code) => {
      logger.warn({ code: code ?? 'unknown' }, 'db idle client error');
    },
  });
  return {
    cfg,
    clients,
    data,
    logger,
    obs,
    region: cfg.AWS_REGION === undefined ? {} : { region: cfg.AWS_REGION },
    fetch: withFixtureNetwork(
      cfg.ENV,
      cfg.FIXTURE_NETWORK_ORIGIN,
      clients.fetch ?? ((url, init) => fetch(url, init)),
    ),
    // T-728: the fixture network is a dev/test stand-in like the others, so boot names it.
    fallbacks: cfg.FIXTURE_NETWORK_ORIGIN === undefined ? [] : ['fixture-network'],
  };
}

/** Builds every API service. */
export function composeApi(cfg: BootConfig, clients: ApiClients = {}): ComposedApi {
  const ctx = context(cfg, clients);
  const { data, logger, obs } = ctx;
  const db: Database = {
    withUserTx: (u, fn) => data.withUserTx(u, fn),
    ping: () => data.ping(),
    markActive: async (tx, userId) => {
      await touchLastActive(tx as Tx, userId);
    },
  };
  const keys = buildKeys(ctx);
  // Before the KV store connects, so a refused signer opens no connection.
  const tokens = buildSigner(ctx);
  const wiredKv = connectApiKv(ctx);
  const [{ keyring }, kv] = [keys, wiredKv.kv];
  const baseAuth = buildAuth(ctx, keyring, kv, tokens);
  const emailReuse = createEmailReuse({
    keys: buildEmailFingerprintKeys(ctx),
    db,
    logger: obs,
  });
  const auth = { ...baseAuth, emailReuse };
  const { store, filesRepo, files } = buildStorage(ctx);
  const contactKeys = buildContactKeys(ctx);
  const flags = createFlagEvaluator(createInMemoryFlagStore([...DEFAULT_FLAGS]));
  // Kill switches never come from the in-memory flags: always the feature_flags rows (T-510).
  const switches = { agents: createTxKillSwitch(), autoKilled: autoKillReader };
  const gmail = buildGmail(ctx, keys, kv);
  // One S3 reveal budget for selfId.get and the copy sheet (T-732), in the shared store.
  const reveals = createRevealBudget(kv);
  const copies = buildCopies(ctx, keys);
  const answers = createAnswersService({ db, keys: keyring, reveals, logger: obs });
  const aiConsent = createAiConsentService();
  // One render service, so the web download and the extension fill share the in-flight cap.
  const documents = createDocumentsService({ db, keyring, store });

  const notifyKeys = buildNotifyKeys(ctx);
  const deps: AppDeps = {
    config: httpConfig(cfg),
    logger,
    db,
    auth,
    principals: createPrincipalResolver(auth),
    ...{ files, filesRepo, answers },
    experience: createExperienceService({
      db,
      ...(keys.importKeyId === undefined
        ? {}
        : { importKeys: new ImportKeyService(keys.kms, keys.importKeyId) }),
      logger: obs,
    }),
    profiles: createProfilesService({ emailReuse }),
    preferences: createPreferencesService(),
    aiConsent,
    ...{ companyPages: createCompanyPagesService(), sendApproval: createSendApprovalService() },
    ...{ ...catalogAndSearch(ctx.cfg.AUTH_COUNTER_KEY, kv), support: createSupportService() },
    notifications: createNotificationsService({
      db,
      notifyHmacKeys: notifyKeys,
      production: ctx.cfg.ENV === 'prod',
      kms: keys.kms,
      notifyKeyId: keys.notifyKeyId,
      vapidPublicKey: ctx.cfg.VAPID_PUBLIC_KEY,
    }),
    voice: createVoiceService(),
    interviews: createInterviewsService(),
    applications: createApplicationsService(
      { adapters: [greenhouse, lever, ashby], allowFixtureHosts: isLocal(cfg.ENV) },
      { db, keys: keyring },
    ),
    documents,
    copySheet: createCopySheetService({ db, keys: keyring, reveals }),
    queue: createQueueService(),
    needsYou: createNeedsYouService({ answers }),
    jobMail: createJobMailService({
      db,
      budget: createJobMailOpenBudget(kv),
      ...(ctx.cfg.JOB_MAIL_DOMAIN === undefined || ctx.cfg.JOB_MAIL_ADDRESS_KEY === undefined
        ? {}
        : {
            addresses: {
              domain: ctx.cfg.JOB_MAIL_DOMAIN,
              key: Buffer.from(ctx.cfg.JOB_MAIL_ADDRESS_KEY, 'utf8'),
              keyring,
            },
          }),
      ...(copies === undefined ? {} : { copies }),
    }),
    insights: createInsightsService(),
    onboarding: createOnboardingService({ answers, aiConsent }),
    privacy: createPrivacyService({
      data,
      exports: { keys: keyring, store },
      // T-803: a deletion request ends every other session and extension token at once.
      revokeSessions: createSessionRevoker({ data, auth }),
    }),
    outreach: createOutreachService({ data, kv, keys: contactKeys, logger }),
    notify: createNotifyService({ data, keys: notifyKeys }),
    agents: createAgentsApiService({
      db: data,
      killSwitch: switches.agents,
      recipientSuppressed: createContactSuppression(contactKeys),
    }),
    practice: buildPractice(ctx, flags),
    extension: createExtensionService({
      db,
      documents,
      keys: keyring,
      adapters: [greenhouse, lever, ashby],
      files,
      allowFixtureHosts: isLocal(cfg.ENV),
    }),
    autoAttempt: buildAutoAttempt(ctx, {
      ...{ db, keyring, filesRepo, store, files, flags },
      autoKilled: switches.autoKilled,
    }),
    billing: buildBilling(ctx),
    gmail,
  };

  const ready = Promise.all([wiredKv.ready, tokens.ready]).then(() => undefined);
  // Awaited by main; a test that never awaits it must not see an unhandled rejection.
  ready.catch(() => undefined);
  return {
    deps,
    integrations: { gmail: gmail !== unconfiguredGmail, stripe: groupEnabled(cfg, 'stripe') },
    fallbacks: ctx.fallbacks,
    switches,
    ready,
    close: async () => {
      await wiredKv.close();
      await data.close();
    },
  };
}
