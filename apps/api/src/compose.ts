/**
 * API composition root (T-701). The only place that turns a validated environment into the real
 * services: database, keys, auth, storage, scanner, integrations. Nothing here reads process.env;
 * everything comes from the BootConfig, and network clients can be injected by tests.
 *
 * Fallbacks for dev and test (each refused outside them, by the config cross-checks and again here):
 * local KMS, in-memory object store, EICAR-only scanner, fake auth provider, ephemeral token
 * signing key and contact key.
 */
import { randomBytes } from 'node:crypto';
import { greenhouse, lever, ashby } from '@autopilot/ats-adapters';
import { createContactSuppression, createFlagKillSwitch, type ContactKey } from '@autopilot/agents';
import { createStripeAdapter } from '@autopilot/billing';
import {
  createFlagEvaluator,
  createInMemoryFlagStore,
  freshChecksGuard,
  VOICE_PRACTICE_CHECKS,
  withFlagGuards,
  type FlagDefinition,
  type FlagEvaluator,
} from '@autopilot/config';
import {
  AwsKms,
  CredentialCipher,
  LocalKms,
  UserKeyring,
  type KeyManagementService,
} from '@autopilot/crypto';
import {
  createDataAccess,
  createWrappedKeyStore,
  readSystemCheck,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  createGmailApi,
  createGmailConnectService,
  createGoogleJwks,
  createGoogleOAuth,
  type Fetch,
  type GmailConnectService,
} from '@autopilot/inbox';
import { loadInterviewPacks } from '@autopilot/intents';
import { createLogger, type LogFields, type Logger as ObsLogger } from '@autopilot/observability';
import { KMSClient } from '@aws-sdk/client-kms';
import { S3Client } from '@aws-sdk/client-s3';
import { createAgentsApiService } from './agents/service.js';
import { createAnswersService } from './answers/service.js';
import { createApplicationsService } from './applications/service.js';
import {
  createDbAuditSink,
  createDbIdentityStore,
  createDbPairingStore,
} from './auth/db-stores.js';
import { FakeProvider } from './auth/fake-provider.js';
import { LocalEs256Signer } from './auth/jwt.js';
import { MemoryKv } from './auth/kv.js';
import { createPrincipalResolver } from './auth/principal.js';
import type { AuthServices, IdentityStore } from './auth/services.js';
import type { AuthProvider, KvStore } from './auth/types.js';
import { WorkOsProvider } from './auth/workos.js';
import { createBillingService } from './billing/service.js';
import type { BillingService } from './billing/types.js';
import { createStripeWebhook } from './billing/webhook.js';
import { groupEnabled, httpConfig, isLocal, type BootConfig } from './config.js';
import type { AppDeps, Database, Logger } from './deps.js';
import { createExperienceService } from './experience/service.js';
import { createExtensionService } from './extension/service.js';
import { createDrizzleFilesRepo } from './files/drizzle-repo.js';
import { createMemoryObjectStore } from './files/memory-store.js';
import type { ObjectStore } from './files/ports.js';
import { createS3Store } from './files/s3-store.js';
import { clamdScanner, createEicarScanner, type Scanner } from './files/scanner.js';
import { createFilesService } from './files/service.js';
import { unconfiguredGmail } from './inbox/unconfigured.js';
import { createInterviewsService } from './interviews/service.js';
import { createNeedsYouService } from './needs-you/service.js';
import { createOnboardingService } from './onboarding/service.js';
import { createOutreachService } from './outreach/service.js';
import { createPracticeService } from './practice/service.js';
import { createPreferencesService } from './preferences/service.js';
import { createPrivacyService } from './privacy/service.js';
import { createProfilesService } from './profiles/service.js';
import { createQueueService } from './queue/service.js';
import { createSupportService } from './support/service.js';
import { createVoiceService } from './voice/service.js';

/** Network clients a test may replace; production builds them from the config. */
export interface ApiClients {
  readonly kms?: KeyManagementService;
  readonly s3?: { readonly client: S3Client; readonly downloadClient: S3Client };
  readonly fetch?: Fetch;
}

export interface ComposedApi {
  readonly deps: AppDeps;
  /** Which integrations are live, for the boot log line (names only). */
  readonly integrations: Readonly<Record<string, boolean>>;
  /** Fallbacks in use (dev/test only), for the boot log line. */
  readonly fallbacks: readonly string[];
  close(): Promise<void>;
}

/** T-111 flag definitions until feature_flags is read from the database: gated features stay off. */
export const DEFAULT_FLAGS: readonly FlagDefinition[] = [
  { key: 'voice_practice', defaultValue: false },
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

/** A wiring problem with a fixed, value-free message, safe to print at boot. */
export class CompositionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompositionError';
  }
}

/** Shared inputs of the builders below. */
interface Ctx {
  readonly cfg: BootConfig;
  readonly clients: ApiClients;
  readonly data: DataAccessHandle;
  readonly logger: Logger;
  readonly obs: ObsLogger;
  readonly region: { readonly region?: string };
  readonly fetch: Fetch;
  /** Dev/test stand-ins in use, for the boot log line. */
  readonly fallbacks: string[];
}

function localOnly(ctx: Ctx, what: string, tag: string): void {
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

interface Keys {
  readonly kms: KeyManagementService;
  readonly keyring: UserKeyring;
  readonly credentialsKeyId: string | undefined;
}

/** T-104: AWS KMS when a data key is configured; otherwise the in-process emulator. */
function buildKeys(ctx: Ctx): Keys {
  const { cfg } = ctx;
  let kms: KeyManagementService;
  let dataKeyId: string;
  let credentialsKeyId = cfg.KMS_CREDENTIALS_KEY_ID;
  if (cfg.KMS_DATA_KEY_ID !== undefined) {
    kms = ctx.clients.kms ?? new AwsKms(new KMSClient(ctx.region));
    dataKeyId = cfg.KMS_DATA_KEY_ID;
  } else {
    localOnly(ctx, 'local KMS', 'local-kms');
    const local = new LocalKms();
    kms = local;
    dataKeyId = local.createKey();
    credentialsKeyId ??= local.createKey();
  }
  const keyring = new UserKeyring({
    kms,
    wrappingKeyId: dataKeyId,
    store: createWrappedKeyStore(ctx.data),
  });
  return { kms, keyring, credentialsKeyId };
}

/**
 * T-103. The KV store is per process until T-709 (shared store); config refuses prod until then.
 * TODO(T-702): AppSecrets must carry AUTH_*_KEY, WORKOS_COOKIE_PASSWORD, the signing key and
 * CONTACT_KEYS (infra/src/constructs/secrets.ts has none of them yet).
 */
function buildAuth(ctx: Ctx, keyring: UserKeyring, kv: KvStore): AuthServices {
  const { cfg } = ctx;
  if (!isLocal(cfg.ENV))
    ctx.logger.warn({ component: 'auth' }, 'kv store is per process until T-709');
  let provider: AuthProvider;
  if (cfg.AUTH_PROVIDER === 'workos') {
    provider = new WorkOsProvider({
      apiKey: cfg.WORKOS_API_KEY ?? '',
      clientId: cfg.WORKOS_CLIENT_ID ?? '',
      cookiePassword: cfg.WORKOS_COOKIE_PASSWORD ?? '',
    });
  } else {
    localOnly(ctx, 'the fake auth provider', 'fake-auth');
    provider = new FakeProvider();
  }
  // The KMS signer adapter is a follow-up item; until it exists prod cannot sign tokens.
  if (cfg.ENV === 'prod')
    throw new CompositionError('the KMS token signer for AUTH_SIGNING_KMS_KEY_ID is not built yet');
  if (cfg.AUTH_SIGNING_KEY_PEM === undefined)
    localOnly(ctx, 'an ephemeral token signing key', 'ephemeral-signing-key');
  const signer = new LocalEs256Signer(cfg.AUTH_SIGNING_KID, cfg.AUTH_SIGNING_KEY_PEM);
  return {
    provider,
    kv,
    audit: createDbAuditSink(ctx.data, cfg.AUTH_COUNTER_KEY),
    identities: provisioningIdentities(createDbIdentityStore(ctx.data), keyring),
    pairings: createDbPairingStore(ctx.data),
    secrets: {
      grantKey: cfg.AUTH_GRANT_KEY,
      csrfKey: cfg.AUTH_CSRF_KEY,
      contextKey: cfg.AUTH_CONTEXT_KEY,
      refreshPepper: cfg.AUTH_REFRESH_PEPPER,
      counterKey: cfg.AUTH_COUNTER_KEY,
    },
    signer,
    verifierKeys: { publicKeys: new Map([[signer.kid, signer.publicKey]]) },
    issuer: new URL(cfg.API_ORIGIN).origin,
    redirectUri: new URL('/v1/auth/callback', cfg.WEB_ORIGIN).href,
    now: Date.now,
  };
}

/** T-109: S3 and clamd, or the dev stand-ins. */
function buildStorage(ctx: Ctx): { store: ObjectStore; scanner: Scanner } {
  const { cfg } = ctx;
  let store: ObjectStore;
  if (groupEnabled(cfg, 'storage')) {
    const s3 = ctx.clients.s3 ?? {
      client: new S3Client(ctx.region),
      // The files hostname serves the clean bucket only (TM-FIL-03).
      downloadClient: new S3Client({
        ...ctx.region,
        ...(cfg.FILES_ENDPOINT === undefined ? {} : { endpoint: cfg.FILES_ENDPOINT }),
        bucketEndpoint: true,
      }),
    };
    store = createS3Store({
      ...s3,
      buckets: {
        quarantine: cfg.S3_QUARANTINE_BUCKET ?? '',
        clean: cfg.S3_DOCUMENTS_BUCKET ?? '',
      },
    });
  } else {
    localOnly(ctx, 'the in-memory object store', 'memory-object-store');
    store = createMemoryObjectStore(cfg.ENV);
  }
  let scanner: Scanner;
  if (cfg.CLAMD_HOST !== undefined && cfg.CLAMD_PORT !== undefined) {
    scanner = clamdScanner({ host: cfg.CLAMD_HOST, port: cfg.CLAMD_PORT });
  } else {
    localOnly(ctx, 'the EICAR-only scanner', 'eicar-scanner');
    scanner = createEicarScanner();
  }
  return { store, scanner };
}

/** T-604: suppression must work wherever outreach does. */
function buildContactKeys(ctx: Ctx): readonly ContactKey[] {
  if (ctx.cfg.CONTACT_KEYS !== undefined) return ctx.cfg.CONTACT_KEYS;
  localOnly(ctx, 'an ephemeral contact key', 'ephemeral-contact-key');
  return [{ version: 1, key: new Uint8Array(randomBytes(32)) }];
}

/** T-504: consent and push intake. The API can seal a Gmail token, never open one. */
function buildGmail(ctx: Ctx, keys: Keys, kv: KvStore): GmailConnectService {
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
    logger: ctx.obs,
  });
}

/** T-508: Stripe when configured; otherwise checkout and portal answer 503 and webhooks 404. */
function buildBilling(ctx: Ctx): BillingService {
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
      logger,
    },
  });
}

/** T-602: practice questions and the guarded voice flag (off unless both checks are fresh). */
function buildPractice(ctx: Ctx, flags: FlagEvaluator) {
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
    applicationName: 'autopilot-api',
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
    fetch: clients.fetch ?? ((url, init) => fetch(url, init)),
    fallbacks: [],
  };
}

export function composeApi(cfg: BootConfig, clients: ApiClients = {}): ComposedApi {
  const ctx = context(cfg, clients);
  const { data, logger } = ctx;
  const db: Database = { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => data.ping() };
  const keys = buildKeys(ctx);
  const keyring = keys.keyring;
  const kv = new MemoryKv();
  const auth = buildAuth(ctx, keyring, kv);
  const { store, scanner } = buildStorage(ctx);
  const filesRepo = createDrizzleFilesRepo(data);
  const files = createFilesService({ repo: filesRepo, store, scanner });
  const contactKeys = buildContactKeys(ctx);
  const flagStore = createInMemoryFlagStore([...DEFAULT_FLAGS]);
  const gmail = buildGmail(ctx, keys, kv);
  const answers = createAnswersService({ db, keys: keyring, logger: ctx.obs });

  const deps: AppDeps = {
    config: httpConfig(cfg),
    logger,
    db,
    auth,
    principals: createPrincipalResolver(auth),
    files,
    filesRepo,
    answers,
    experience: createExperienceService({ db, keys: keyring, logger: ctx.obs }),
    profiles: createProfilesService(),
    preferences: createPreferencesService(),
    support: createSupportService(),
    voice: createVoiceService(),
    interviews: createInterviewsService(),
    applications: createApplicationsService(),
    queue: createQueueService(),
    needsYou: createNeedsYouService({ answers }),
    onboarding: createOnboardingService({ answers }),
    // TODO(T-702): wire revokeSessions once IdentityStore can map a user to its WorkOS id.
    privacy: createPrivacyService({ data, exports: { keys: keyring, store } }),
    outreach: createOutreachService({ data, kv, keys: contactKeys, logger }),
    agents: createAgentsApiService({
      db: data,
      killSwitch: createFlagKillSwitch(flagStore),
      recipientSuppressed: createContactSuppression(contactKeys),
    }),
    practice: buildPractice(ctx, createFlagEvaluator(flagStore)),
    extension: createExtensionService({
      db,
      keys: keyring,
      adapters: [greenhouse, lever, ashby],
      files,
      allowFixtureHosts: isLocal(cfg.ENV),
    }),
    billing: buildBilling(ctx),
    gmail,
  };

  return {
    deps,
    integrations: { gmail: gmail !== unconfiguredGmail, stripe: groupEnabled(cfg, 'stripe') },
    fallbacks: ctx.fallbacks,
    close: () => data.close(),
  };
}
