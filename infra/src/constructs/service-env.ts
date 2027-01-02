import { publicSignup } from '../launch-gate.js';
import type { EnvConfig, GmailInputs } from '../config.js';
import { DB_LOGIN_BY_SERVICE, EMPLOYER_WORKER_LOGINS, SERVICE_NAMESPACE } from './compute.js';
import type { AppSecretName } from './secrets.js';

/** The long-running application services (the scanner has no application configuration). */
export type AppService =
  | 'api'
  | 'workers'
  | 'privacyWorkers'
  | 'gmailWorkers'
  | 'crawlWorkers'
  | 'web'
  | 'admin'
  | 'employerApi'
  | 'employerWeb'
  | 'employerWorker';

export const API_PORT = 8080;
export const WEB_PORT = 3000;
export const ADMIN_PORT = 8090;
export const WORKERS_HEALTH_PORT = 8081;
/** The most crawl tasks autoscaling runs (T-950 D7); WORKER_MAX_SLOTS is twice this. */
export const CRAWL_WORKERS_MAX_TASKS = 10;
export const CLAMD_PORT = 3310;
/** T-965 part 5: the employer API (inside the cluster only) and the employer web. */
export const EMPLOYER_API_PORT = 8090;
export const EMPLOYER_WEB_PORT = 3100;

/** The names clients use inside the cluster (Service Connect aliases). */
export const API_INTERNAL_HOST = `api.${SERVICE_NAMESPACE}`;
export const SCANNER_INTERNAL_HOST = `scanner.${SERVICE_NAMESPACE}`;
/** Reachable only from the employer web (platform-stack); never a public host. */
export const EMPLOYER_API_INTERNAL_HOST = `employer-api.${SERVICE_NAMESPACE}`;

export interface ServiceHosts {
  readonly app: string;
  readonly api: string;
  readonly admin: string;
  /** T-965 D1 and O1: the employer web's own origin. */
  readonly employer: string;
}

export function serviceHosts(domain: string): ServiceHosts {
  return {
    app: `app.${domain}`,
    api: `api.${domain}`,
    admin: `admin.${domain}`,
    employer: `employers.${domain}`,
  };
}

/** The host the API's signed download URLs name: the clean bucket, virtual-hosted, in this region. */
export function documentsHost(i: Pick<EnvInputs, 'documentsBucket' | 'region'>): string {
  return `${i.documentsBucket}.s3.${i.region}.amazonaws.com`;
}

/** Everything the plain (non-secret) environment is built from; all of it is stack outputs. */
export interface EnvInputs {
  readonly config: EnvConfig;
  readonly hosts: ServiceHosts;
  readonly region: string;
  readonly dbEndpoint: string;
  readonly dataKeyArn: string;
  readonly credentialsKeyArn: string;
  readonly objectsKeyArn: string;
  /** Resume import staging keys (T-203, ADR-0026 amendment). */
  readonly importKeyArn: string;
  readonly sharedCopiesKeyArn: string;
  /** The no-egress resume extractor Lambda (T-203 section 4.1). */
  readonly resumeExtractFunction: string;
  readonly documentsBucket: string;
  readonly quarantineBucket: string;
  readonly tracesBucket: string;
  readonly deletionLedgerBucket: string;
  /** The Object Lock audit export bucket and its key (CO-20); the general workers write to it. */
  readonly auditExportBucket: string;
  readonly auditExportKeyArn: string;
  readonly breakerFunction: string;
  readonly reviewerFunction: string;
  readonly dbAuditLogGroup: string;
  readonly notifyKeyArn: string;
  /** T-890: the key that signs device tokens, and the other keys whose tokens are accepted. */
  readonly tokenSigning: {
    readonly signingAlias: string;
    readonly otherPublishedAliases: readonly string[];
  };
  /**
   * The shared KV store (T-709 cache, wired into the API by T-810): its TLS endpoint, the cache name
   * IAM tokens are minted for, the API's own cache user (limited to `ap:` keys), and the general
   * workers' cache user (limited to `crawl:` keys, the shared crawl budget).
   */
  readonly kv: {
    readonly endpoint: string;
    readonly cacheName: string;
    readonly apiUser: string;
    readonly workersUser: string;
    /** The employer API's cache user (`emp:` keys); set only where employer is configured. */
    readonly employerUser?: string;
  };
  /**
   * Notification email and push (T-717 part 5c): `NotifyMail.workerEnvironment()`, present only when
   * the environment has a mail stack. The workers' notify settings are all or nothing (a partial
   * group refuses to boot), so every one of them keys off this.
   */
  readonly notify?: Readonly<Record<string, string>>;
  /** Gmail settings, present only when the environment configures all of them (all or nothing). */
  readonly gmail?: GmailInputs;
  /** The public half of the VAPID key pair (not a secret), for the API's `vapid-public-key` route. */
  readonly vapidPublicKey?: string;
  /** Google federation settings for Android push (T-934); none is a secret. */
  readonly fcm?: { projectId: string; audience: string; serviceAccount: string };
  /**
   * T-759: what the general workers' launcher needs to start a runner task, present only where the
   * Auto lane is deployed. All or nothing in the worker's boot config. It opens no send route.
   */
  readonly autoRunner?: AutoRunnerInputs;
  /** Short build identity (the image digest prefix) logged with every line. */
  readonly version: string;
}

export interface AutoRunnerInputs {
  readonly cluster: string;
  readonly taskFamily: string;
  /** JSON: each hiring system's runner subnet ids (`Stack.toJsonString`, the ids are tokens). */
  readonly subnetsJson: string;
  readonly securityGroup: string;
  readonly handoffBucket: string;
  readonly kmsKeyArn: string;
}

/** `ENV` is `prod` or `staging`; dev is the first deployed environment and runs as staging. */
export function deployEnv(config: EnvConfig): 'prod' | 'staging' {
  return config.name === 'prod' ? 'prod' : 'staging';
}

const dbUrl = (i: EnvInputs, login: string): string =>
  `postgres://${login}@${i.dbEndpoint}:5432/autopilot`;

/**
 * The plain environment of one service. Secrets come from `SECRET_ENV`, never from here. Every name
 * here must exist in that process's boot schema (the services test diffs them), so a typo or a
 * removed setting fails a test instead of a deploy.
 */
export function plainEnvironment(service: AppService, i: EnvInputs): Record<string, string> {
  const env = deployEnv(i.config);
  const common = { ENV: env, AUTOPILOT_ENV: env, LOG_LEVEL: 'info', SERVICE_VERSION: i.version };
  const dbCommon = (login: string): Record<string, string> => ({
    DATABASE_URL: dbUrl(i, login),
    DB_IAM_AUTH: '1',
    AWS_REGION: i.region,
  });
  const { services } = i.config;
  switch (service) {
    case 'api':
      return {
        ...common,
        ...dbCommon(DB_LOGIN_BY_SERVICE.api),
        HOST: '0.0.0.0',
        PORT: String(API_PORT),
        TRUST_PROXY_HOPS: '1',
        // T-991: `true` only when the deployed commit's launch gate is go.
        PUBLIC_SIGNUP: publicSignup(),
        API_ORIGIN: `https://${i.hosts.api}`,
        WEB_ORIGIN: `https://${i.hosts.app}`,
        WORKOS_CLIENT_ID: services.workosClientId ?? '',
        KMS_DATA_KEY_ID: i.dataKeyArn,
        KMS_CREDENTIALS_KEY_ID: i.credentialsKeyArn,
        KMS_IMPORT_KEY_ID: i.importKeyArn,
        KMS_SHARED_COPIES_KEY_ID: i.sharedCopiesKeyArn,
        // T-890: every deployed environment signs with KMS, so dev and staging prove it before prod.
        AUTH_SIGNING_KMS_KEY_ID: i.tokenSigning.signingAlias,
        ...(i.tokenSigning.otherPublishedAliases.length === 0
          ? {}
          : { AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS: i.tokenSigning.otherPublishedAliases.join(',') }),
        S3_QUARANTINE_BUCKET: i.quarantineBucket,
        S3_DOCUMENTS_BUCKET: i.documentsBucket,
        // T-810: rate limits, lockout and OAuth state shared by every API task, IAM over TLS.
        KV_URL: `rediss://${i.kv.endpoint}`,
        KV_USER: i.kv.apiUser,
        KV_CACHE_NAME: i.kv.cacheName,
        ...(services.mobileRedirectUris === undefined
          ? {}
          : { MOBILE_REDIRECT_URIS: services.mobileRedirectUris }),
        ...(i.gmail === undefined
          ? {}
          : {
              GOOGLE_OAUTH_CLIENT_ID: i.gmail.clientId,
              GMAIL_REDIRECT_URI: `https://${i.hosts.api}/v1/inbox/gmail/callback`,
              GMAIL_PUSH_AUDIENCE: `https://${i.hosts.api}/v1/webhooks/gmail`,
              GMAIL_PUSH_SERVICE_ACCOUNT: i.gmail.pushServiceAccount,
              GMAIL_PUSH_SUBSCRIPTION: i.gmail.pushSubscription,
            }),
        ...(i.notify === undefined ? {} : { KMS_NOTIFY_KEY_ID: i.notifyKeyArn }),
        ...(i.notify === undefined || i.vapidPublicKey === undefined
          ? {}
          : { VAPID_PUBLIC_KEY: i.vapidPublicKey }),
      };
    case 'workers':
      return {
        ...common,
        ...dbCommon(DB_LOGIN_BY_SERVICE.workers),
        WORKER_ROLE: 'general',
        // Executor slots (T-702): twice the maximum of four tasks, so a rolling deploy can start tasks first.
        WORKER_MAX_SLOTS: '8',
        WEB_ORIGIN: `https://${i.hosts.app}`,
        LLM_MODE: 'live',
        LLM_ALLOW_LIVE: '1',
        LLM_DAILY_CEILING_USD: String(i.config.llmDailyCeilingUsd),
        KMS_OBJECTS_KEY_ID: i.objectsKeyArn,
        KMS_IMPORT_KEY_ID: i.importKeyArn,
        RESUME_EXTRACT_FUNCTION: i.resumeExtractFunction,
        S3_QUARANTINE_BUCKET: i.quarantineBucket,
        S3_DOCUMENTS_BUCKET: i.documentsBucket,
        S3_TRACES_BUCKET: i.tracesBucket,
        AUDIT_EXPORT_BUCKET: i.auditExportBucket,
        KMS_AUDIT_EXPORT_KEY_ID: i.auditExportKeyArn,
        // T-716: only the workers scan uploads, so only they know where clamd is.
        CLAMD_HOST: SCANNER_INTERNAL_HOST,
        CLAMD_PORT: String(CLAMD_PORT),
        // T-714/T-810: board crawling's shared per-host budget, IAM over TLS as the workers' own
        // cache user on `crawl:` keys. Without it discovery stays off (never a per-task budget).
        CRAWL_KV_URL: `rediss://${i.kv.endpoint}`,
        CRAWL_KV_USER: i.kv.workersUser,
        CRAWL_KV_CACHE_NAME: i.kv.cacheName,
        ...(i.autoRunner === undefined
          ? {}
          : {
              AUTO_RUNNER_CLUSTER: i.autoRunner.cluster,
              AUTO_RUNNER_TASK_DEFINITION: i.autoRunner.taskFamily,
              AUTO_RUNNER_SUBNETS: i.autoRunner.subnetsJson,
              AUTO_RUNNER_SECURITY_GROUP: i.autoRunner.securityGroup,
              AUTO_RUNNER_HANDOFF_BUCKET: i.autoRunner.handoffBucket,
              AUTO_RUNNER_KMS_KEY_ID: i.autoRunner.kmsKeyArn,
            }),
        ...(i.notify === undefined ? {} : { KMS_NOTIFY_KEY_ID: i.notifyKeyArn, ...i.notify }),
        ...(i.notify === undefined || i.fcm === undefined
          ? {}
          : {
              NOTIFY_FCM_PROJECT_ID: i.fcm.projectId,
              NOTIFY_FCM_AUDIENCE: i.fcm.audience,
              NOTIFY_FCM_SERVICE_ACCOUNT: i.fcm.serviceAccount,
            }),
        // Outside prod the senders refuse everyone not listed; unset lists mean nobody (#351).
        ...(i.notify === undefined || env === 'prod'
          ? {}
          : {
              NOTIFY_ALLOW_EMAILS: services.notifyAllowEmails,
              NOTIFY_ALLOW_USER_IDS: services.notifyAllowUserIds,
            }),
      };
    case 'privacyWorkers':
      return {
        ...common,
        ...dbCommon(DB_LOGIN_BY_SERVICE.privacyWorkers),
        WORKER_ROLE: 'privacy',
        WORKER_MAX_SLOTS: '2',
        WEB_ORIGIN: `https://${i.hosts.app}`,
        KMS_DATA_KEY_ID: i.dataKeyArn,
        KMS_SHARED_COPIES_KEY_ID: i.sharedCopiesKeyArn,
        KMS_CREDENTIALS_KEY_ID: i.credentialsKeyArn,
        S3_QUARANTINE_BUCKET: i.quarantineBucket,
        S3_DOCUMENTS_BUCKET: i.documentsBucket,
        S3_TRACES_BUCKET: i.tracesBucket,
        DELETION_LEDGER_BUCKET: i.deletionLedgerBucket,
        BREAKGLASS_REVIEW_FUNCTION: i.reviewerFunction,
        BREAKGLASS_DB_LOG_GROUP: i.dbAuditLogGroup,
      };
    case 'gmailWorkers': {
      // CO-18: deployed only with the Gmail settings (services-stack), so they are always here.
      const gmail = i.gmail;
      if (gmail === undefined) throw new Error('gmail workers need the Gmail settings');
      return {
        ...common,
        ...dbCommon(DB_LOGIN_BY_SERVICE.gmailWorkers),
        WORKER_ROLE: 'gmail',
        // Executor slots (T-702): twice the desired count (GMAIL_WORKERS_MIN_TASKS, 1).
        WORKER_MAX_SLOTS: '2',
        WEB_ORIGIN: `https://${i.hosts.app}`,
        LLM_MODE: 'live',
        LLM_ALLOW_LIVE: '1',
        LLM_DAILY_CEILING_USD: String(i.config.llmDailyCeilingUsd),
        KMS_CREDENTIALS_KEY_ID: i.credentialsKeyArn,
        GOOGLE_OAUTH_CLIENT_ID: gmail.clientId,
        GMAIL_REDIRECT_URI: `https://${i.hosts.api}/v1/inbox/gmail/callback`,
        GMAIL_PUSH_TOPIC: gmail.pushTopic,
      };
    }
    case 'crawlWorkers':
      return {
        ...common,
        ...dbCommon(DB_LOGIN_BY_SERVICE.crawlWorkers),
        WORKER_ROLE: 'crawl',
        // Executor slots (T-702): twice the autoscaling maximum of ten tasks (CRAWL_WORKERS_MAX_TASKS).
        WORKER_MAX_SLOTS: '20',
        // The crawler's honest user agent names this origin (T-950).
        WEB_ORIGIN: `https://${i.hosts.app}`,
        // T-714/T-950: the shared per-host budget, IAM over TLS as the workers' cache user on
        // `crawl:` keys. The role refuses to boot without it (never a per-task budget).
        CRAWL_KV_URL: `rediss://${i.kv.endpoint}`,
        CRAWL_KV_USER: i.kv.workersUser,
        CRAWL_KV_CACHE_NAME: i.kv.cacheName,
      };
    case 'admin':
      return {
        ...common,
        ...dbCommon(DB_LOGIN_BY_SERVICE.admin),
        HOST: '0.0.0.0',
        PORT: String(ADMIN_PORT),
        TRUST_PROXY_HOPS: '1',
        ADMIN_ORIGIN: `https://${i.hosts.admin}`,
        STAFF_EMAIL_DOMAIN: services.staffEmailDomain ?? '',
        WORKOS_STAFF_ORG_ID: services.workosStaffOrgId ?? '',
        WORKOS_CLIENT_ID: services.workosClientId ?? '',
        HARDWARE_KEY_AAGUIDS: services.hardwareKeyAaguids,
        // T-991: the one staff account that may make sign-up codes; empty means nobody.
        INVITE_STAFF_EMAIL: services.inviteStaffEmail ?? '',
        BREAKGLASS_BROKER_FUNCTION: i.breakerFunction,
      };
    case 'web':
      return {
        NODE_ENV: 'production',
        // Web boot refuses a deployed environment without EXPORTS_DOWNLOAD_HOST (privacy-view.ts).
        AUTOPILOT_ENV: env,
        // T-817: the version on every web log line, as on the API's.
        SERVICE_VERSION: i.version,
        API_INTERNAL_ORIGIN: `http://${API_INTERNAL_HOST}:${String(API_PORT)}`,
        // T-802: the entry the load balancer appended to X-Forwarded-For is the visitor.
        WEB_TRUST_PROXY_HOPS: '1',
        NEXT_PUBLIC_API_ORIGIN: `https://${i.hosts.api}`,
        // The only host an export download link may send the browser to (ASVS V3.7.2): the API signs
        // those links against the clean bucket's regional host (docs/design/T-702.md section 15).
        EXPORTS_DOWNLOAD_HOST: documentsHost(i),
        ...(services.extensionRedirectUris === undefined
          ? {}
          : { EXTENSION_REDIRECT_URIS: services.extensionRedirectUris }),
        // T-902: the phone hand-off pages and the app-link association files.
        ...mobileEnv(services),
      };
    case 'employerApi': {
      // T-965 part 5: deployed only with services.employer (services-stack), so these are set.
      const employer = services.employer;
      const kvUser = i.kv.employerUser;
      if (employer === undefined || kvUser === undefined)
        throw new Error('the employer API needs the employer settings');
      return {
        ...common,
        ...dbCommon(DB_LOGIN_BY_SERVICE.employerApi),
        HOST: '0.0.0.0',
        PORT: String(EMPLOYER_API_PORT),
        // Its only caller is the employer web task, which signs the visitor (T-802); no proxy hop.
        TRUST_PROXY_HOPS: '0',
        EMPLOYER_WEB_ORIGIN: `https://${i.hosts.employer}`,
        EMPLOYER_AUTH_PROVIDER: 'workos',
        EMPLOYER_WORKOS_CLIENT_ID: employer.workosClientId,
        KV_URL: `rediss://${i.kv.endpoint}`,
        KV_USER: kvUser,
        KV_CACHE_NAME: i.kv.cacheName,
      };
    }
    case 'employerWeb':
      return {
        NODE_ENV: 'production',
        // Boot refuses a deployed process without its assertion key (client-assertion-keys.ts).
        EMPLOYER_DEPLOYED: '1',
        EMPLOYER_API_INTERNAL_ORIGIN: `http://${EMPLOYER_API_INTERNAL_HOST}:${String(EMPLOYER_API_PORT)}`,
        // T-802: the entry the load balancer appended to X-Forwarded-For is the visitor.
        EMPLOYER_TRUST_PROXY_HOPS: '1',
      };
    case 'employerWorker':
      return {
        ...common,
        // One address per loop, each naming its own login. Never DATABASE_URL: its boot refuses that.
        LISTING_DATABASE_URL: dbUrl(i, EMPLOYER_WORKER_LOGINS.listing),
        VERIFIER_DATABASE_URL: dbUrl(i, EMPLOYER_WORKER_LOGINS.verifier),
        DB_IAM_AUTH: '1',
        AWS_REGION: i.region,
        HEALTH_PORT: String(WORKERS_HEALTH_PORT),
        // The company check's honest user agent names this origin's /bot page.
        WEB_ORIGIN: `https://${i.hosts.app}`,
        // EMPLOYER_LISTING is left out on purpose: published jobs wait until a candidate can apply to
        // them in the app. T-969 adds it, with LLM_MODE, LLM_ALLOW_LIVE and the embedding key.
      };
  }
}

/** The web's phone hand-off settings (T-902); each is left out when its context value is unset. */
function mobileEnv(services: {
  readonly mobileRedirectUris: string | undefined;
  readonly mobileIosTeamId: string | undefined;
  readonly mobileAndroidCertSha256: string | undefined;
}): Record<string, string> {
  return {
    ...(services.mobileRedirectUris === undefined
      ? {}
      : { MOBILE_REDIRECT_URIS: services.mobileRedirectUris }),
    ...(services.mobileIosTeamId === undefined
      ? {}
      : { MOBILE_IOS_TEAM_ID: services.mobileIosTeamId }),
    ...(services.mobileAndroidCertSha256 === undefined
      ? {}
      : { MOBILE_ANDROID_CERT_SHA256: services.mobileAndroidCertSha256 }),
  };
}

/**
 * Which environment variable comes from which field of which secret. Every secret is a JSON object
 * whose keys are the environment variable names it provides (docs/runbooks/deploy.md); ECS injects one
 * field per variable, so a task never receives a field it does not name. Secrets a service may read
 * (`SECRETS_BY_SERVICE`) but that are not listed here are not injected: their variables are not in
 * that process's boot schema yet.
 */
export interface SecretField {
  readonly secret: AppSecretName;
  readonly name: string;
}

const field = (secret: AppSecretName, name: string): SecretField => ({ secret, name });

export const SECRET_ENV: Record<AppService, readonly SecretField[]> = {
  api: [
    field('workos-api-key', 'WORKOS_API_KEY'),
    field('api-auth-keys', 'AUTH_GRANT_KEY'),
    field('api-auth-keys', 'AUTH_CSRF_KEY'),
    field('api-auth-keys', 'AUTH_CONTEXT_KEY'),
    field('api-auth-keys', 'AUTH_REFRESH_PEPPER'),
    field('api-auth-keys', 'AUTH_COUNTER_KEY'),
    field('api-auth-keys', 'WORKOS_COOKIE_PASSWORD'),
    field('contact-keys', 'CONTACT_KEYS'),
    // T-717: K_notify, so the public unsubscribe route can hash tokens; the API boot requires it outside dev.
    field('notify-hmac-key', 'NOTIFY_KEYS'),
    field('email-fingerprint-key', 'EMAIL_FINGERPRINT_KEYS'),
    field('client-assertion-key', 'CLIENT_ASSERTION_KEYS'),
    // T-810: the shared KV store's key HMAC (API only; the workers' crawl budget has its own).
    field('kv-key-secret', 'KV_KEY_SECRET'),
    field('invite-code-key', 'INVITE_CODE_KEY'),
    field('stripe-secret-key', 'STRIPE_SECRET_KEY'),
    field('stripe-webhook-secret', 'STRIPE_WEBHOOK_SECRETS'),
  ],
  workers: [
    field('anthropic-api-key', 'ANTHROPIC_API_KEY'),
    field('voyage-api-key', 'VOYAGE_API_KEY'),
    field('contact-keys', 'CONTACT_KEYS'),
    field('stripe-secret-key', 'STRIPE_SECRET_KEY'),
    field('stripe-billing-hmac-key', 'STRIPE_BILLING_HMAC_KEYS'),
    // T-810: the crawl budget's key HMAC (never kv-key-secret, which stays with the API).
    field('crawl-key-secret', 'CRAWL_KV_KEY_SECRET'),
  ],
  privacyWorkers: [
    field('workos-api-key', 'WORKOS_API_KEY'),
    field('stripe-secret-key', 'STRIPE_SECRET_KEY'),
  ],
  gmailWorkers: [
    field('anthropic-api-key', 'ANTHROPIC_API_KEY'),
    field('google-oauth-client', 'GOOGLE_OAUTH_CLIENT_SECRET'),
  ],
  // T-950: the budget's key HMAC only.
  crawlWorkers: [field('crawl-key-secret', 'CRAWL_KV_KEY_SECRET')],
  admin: [
    field('workos-api-key', 'WORKOS_API_KEY'),
    field('admin-session-secret', 'SESSION_SECRET'),
    // T-991: the console hashes a new sign-up code with the key the API checks it with.
    field('invite-code-key', 'INVITE_CODE_KEY'),
  ],
  web: [field('client-assertion-key', 'CLIENT_ASSERTION_KEYS')],
  // T-965 part 5: the employer's own keys only. Each field is the variable it provides, so the
  // WorkOS API key the employer client uses is its own field (docs/runbooks/employer.md).
  employerApi: [
    field('employer-auth-keys', 'EMPLOYER_WORKOS_API_KEY'),
    field('employer-auth-keys', 'EMPLOYER_AUTH_KEY'),
    field('employer-auth-keys', 'EMPLOYER_WORKOS_COOKIE_PASSWORD'),
    field('employer-auth-keys', 'KV_KEY_SECRET'),
    field('employer-client-assertion-key', 'EMPLOYER_CLIENT_ASSERTION_KEYS'),
  ],
  employerWeb: [field('employer-client-assertion-key', 'EMPLOYER_CLIENT_ASSERTION_KEYS')],
  employerWorker: [],
};

/**
 * The secret fields one service gets in an environment with or without the notification stack and
 * Gmail. The workers' `NOTIFY_KEYS` (K_notify, `1:<base64>`) joins the other notify settings only when
 * the mail stack exists, and the API's Google client secret joins its Gmail settings only when they
 * are configured, so neither group is ever half set. The gmail workers exist only with Gmail
 * configured, so their client secret is in `SECRET_ENV` (CO-18).
 */
export function secretEnvFor(
  service: AppService,
  features: { readonly notify: boolean; readonly gmail: boolean },
): readonly SecretField[] {
  const extra: SecretField[] = [];
  if (service === 'workers' && features.notify) extra.push(field('notify-hmac-key', 'NOTIFY_KEYS'));
  if (service === 'api' && features.gmail)
    extra.push(field('google-oauth-client', 'GOOGLE_OAUTH_CLIENT_SECRET'));
  return extra.length === 0 ? SECRET_ENV[service] : [...SECRET_ENV[service], ...extra];
}
