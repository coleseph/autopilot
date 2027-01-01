import {
  deploymentIssues,
  groupIssues,
  LocalKmsSeed,
  localOnlyIssues,
  parseBootEnv,
  withSystemTestRefusal,
  FixtureNetworkOrigin,
  VersionedKeys,
  type Issue,
  type RawEnv,
} from '@autopilot/config';
import { z } from 'zod';
import { StartLimits } from './start/meter';

/** What the HTTP layer reads (buildApp). Every field has a default, so route tests parse `{ ENV }` alone. */
export const ConfigSchema = z.object({
  ENV: z.enum(['dev', 'test', 'staging', 'prod']).default('dev'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  /** Number of proxy hops to trust: 1 behind the ALB, 0 in dev. Never "true" (T-108 S4). */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  WEB_ORIGIN: z.url().default('http://localhost:3000'),
  /**
   * T-802: the web task's client-assertion keys (`1:<base64 32 bytes>,2:...`, the first signs, all verify).
   * Without them every assertion is ignored and the visitor is whoever the load balancer saw.
   */
  CLIENT_ASSERTION_KEYS: VersionedKeys.optional(),
  EXTENSION_ORIGIN: z
    .string()
    .regex(/^chrome-extension:\/\/[a-p]{32}$/)
    .optional(),
});
export type Config = z.infer<typeof ConfigSchema>;

/** Read the HTTP settings only; throws on invalid input. The process entry uses `loadBootConfig`. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return ConfigSchema.parse(env);
}

/* ------------------------------------------------------------------------------------------------
 * Boot configuration (T-701): every variable the API process reads, validated once at startup.
 *
 * Rules:
 * - A secret is never printed. Errors name the variable and the kind of problem only.
 * - Optional integrations (storage, clamd, Gmail, Stripe) are all-or-nothing groups: set every
 *   variable of a group or none. A partly set group fails naming the missing variables, so a typo
 *   cannot silently disable an integration.
 * - Staging and prod must run on real infrastructure: KMS, S3, clamd, WorkOS, a persistent token
 *   signing key and the contact key. Dev and test fall back to in-process stand-ins, each refused
 *   outside dev/test by the code that builds it.
 * ---------------------------------------------------------------------------------------------- */

const secret = (min: number) => z.string().min(min);
const optional = <T extends z.ZodType>(s: T) => s.optional();

/** `1:<base64>,2:<base64>`: every retained contact key version (T-604 rotation). */
const ContactKeys = VersionedKeys;

/** Comma-separated webhook signing secrets, current first (two during a rotation). */
const WebhookSecrets = z
  .string()
  .regex(/^whsec_[A-Za-z0-9]{16,}(,whsec_[A-Za-z0-9]{16,})?$/)
  .transform((raw) => raw.split(','));

/**
 * T-901 T7: exact claimed-HTTPS app links a mobile pairing may return to, comma separated. HTTPS
 * only, no custom schemes, no query or fragment, at most 8. Unset or `none`: mobile pairing is
 * refused. Prod must set one or the other, so its boot forces the decision (T-902) without
 * forcing the store accounts.
 */
const MobileRedirectUris = z.union([
  z.literal('none').transform((): string[] => []),
  z
    .string()
    .transform((raw) =>
      raw
        .split(',')
        .map((u) => u.trim())
        .filter(Boolean),
    )
    .pipe(
      z
        .array(
          z
            .url({ protocol: /^https$/ })
            .max(200)
            .refine((u) => {
              const p = new URL(u);
              return !p.search && !p.hash && !p.username && !p.password && p.href === u;
            }, 'must be an exact https URL with no query, fragment or credentials'),
        )
        .min(1)
        .max(8),
    ),
]);

export const BootSchema = ConfigSchema.extend({
  /** Must equal AUTOPILOT_ENV (the deployment signal the submit guard reads); checked below. */
  AUTOPILOT_ENV: z.enum(['dev', 'test', 'staging', 'prod']).optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /** T-718: `emf` writes metrics to stdout for CloudWatch. Default: emf in staging and prod, else none. */
  METRICS_EXPORT: optional(z.enum(['emf', 'none'])),
  SERVICE_VERSION: z.string().max(64).default('dev'),

  DATABASE_URL: z.url(),
  /** T-728 system test only (dev/test, never in a deployed process): the fixture network. */
  FIXTURE_NETWORK_ORIGIN: optional(FixtureNetworkOrigin),
  /** T-728 D4: the dev/test object directory shared with the workers (absolute path). */
  DEV_OBJECT_DIR: optional(z.string().regex(/^\/[^\0]*$/)),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /** Longest a request waits for a pooled connection before it gets a 503 (T-806). */
  DB_ACQUIRE_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(3000),
  /** "1": connect with an IAM token as the *_login role and verify TLS against DB_SSL_CA_FILE (T-702). */
  DB_IAM_AUTH: optional(z.literal('1')),
  DB_SSL_CA_FILE: optional(z.string().min(1)),

  /** Public origin of this API; the `iss` of extension tokens. */
  API_ORIGIN: z.url(),
  MOBILE_REDIRECT_URIS: optional(MobileRedirectUris),

  AUTH_PROVIDER: z.enum(['workos', 'fake']).default('workos'),
  /**
   * T-991: only the exact text `true` opens sign-up to everyone; a missing or unreadable value
   * means by invitation. The deploy sets it from docs/security/launch-gate.json.
   */
  PUBLIC_SIGNUP: z.string().optional(),
  /** Dev and test only, with AUTH_PROVIDER=fake: sign in as this user with no hosted page (dev:stack). */
  AUTH_DEV_EMAIL: optional(z.email()),
  /** Local only, with AUTH_DEV_EMAIL: a file holding the email to sign in as next (system test, T-810). */
  AUTH_DEV_USER_FILE: optional(z.string().min(1).max(4096)),
  WORKOS_API_KEY: optional(secret(16)),
  WORKOS_CLIENT_ID: optional(z.string().min(8)),
  WORKOS_COOKIE_PASSWORD: optional(secret(32)),
  AUTH_GRANT_KEY: secret(32),
  AUTH_CSRF_KEY: secret(32),
  AUTH_CONTEXT_KEY: secret(32),
  AUTH_REFRESH_PEPPER: secret(32),
  AUTH_COUNTER_KEY: secret(32),
  /**
   * PKCS#8 PEM of the ES256 key that signs device tokens, refused in prod and beside a KMS key.
   * Dev without it: ephemeral key.
   */
  AUTH_SIGNING_KEY_PEM: optional(z.string().includes('PRIVATE KEY')),
  /** The KMS asymmetric key (ECC_NIST_P256) that signs device tokens (T-890). Required in prod. */
  AUTH_SIGNING_KMS_KEY_ID: optional(z.string().min(1)),
  /**
   * Other KMS keys whose tokens are accepted, comma-separated: the next key before a rotation and
   * the last one after it (docs/runbooks/api-process.md).
   */
  AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS: optional(
    z
      .string()
      .transform((v) => v.split(',').map((id) => id.trim()))
      .pipe(z.array(z.string().min(1)).min(1).max(3)),
  ),
  /** The key id of the PEM or ephemeral key. A KMS key's id is its own thumbprint. */
  AUTH_SIGNING_KID: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}$/)
    .default('api-1'),

  AWS_REGION: optional(z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/)),
  /** `alias/autopilot/<env>/data`: wraps per-user DEKs. Unset (dev/test only): local KMS. */
  KMS_DATA_KEY_ID: optional(z.string().min(1)),
  /** Dev and test only: the seed `pnpm dev:stack` shares so the workers can unwrap API keys. */
  LOCAL_KMS_SEED: optional(LocalKmsSeed),

  // Storage group.
  // No dots: signed URLs are virtual-hosted (`<bucket>.s3.<region>.amazonaws.com`) and a dotted name
  // breaks the wildcard certificate (T-702 design section 15).
  S3_QUARANTINE_BUCKET: optional(z.string().regex(/^[a-z0-9-]{3,63}$/)),
  S3_DOCUMENTS_BUCKET: optional(z.string().regex(/^[a-z0-9-]{3,63}$/)),

  // Malware scanner group.

  // Gmail group (T-504).
  GOOGLE_OAUTH_CLIENT_ID: optional(z.string().min(8)),
  GOOGLE_OAUTH_CLIENT_SECRET: optional(secret(16)),
  GMAIL_REDIRECT_URI: optional(z.url()),
  /**
   * Opens the phone's Gmail connect (T-926). Off until the app claims `/m/gmail-return`: without that
   * claim the return nonce cannot reach the app.
   */
  GMAIL_MOBILE_CONNECT: optional(z.literal('on')),
  GMAIL_PUSH_AUDIENCE: optional(z.url()),
  GMAIL_PUSH_SERVICE_ACCOUNT: optional(z.email()),
  GMAIL_PUSH_SUBSCRIPTION: optional(z.string().regex(/^projects\/[^/]+\/subscriptions\/[^/]+$/)),
  /** Dedicated credentials key (TM-INB-01). Unset with local KMS: a local key. */
  KMS_CREDENTIALS_KEY_ID: optional(z.string().min(1)),
  /**
   * Import CMK (ADR-0026 amendment): the API only opens staged resume text, read-only, during the
   * 24-hour review. Unset with local KMS: a local key; unset on AWS: staged text is unavailable.
   */
  KMS_IMPORT_KEY_ID: optional(z.string().min(1)),
  /** `alias/autopilot/<env>/notify`: encrypts web push auth secrets. Unset: push subscribe is unavailable. */
  KMS_NOTIFY_KEY_ID: optional(z.string().min(1)),
  /** T-1015: the bucket and key of the 7-day readable copies of employers' replies; both or neither. */
  JOB_MAIL_COPY_BUCKET: optional(z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)),
  KMS_MAIL_COPY_KEY_ID: optional(z.string().min(1)),
  /** T-1017: the key that opens Gmail's confirmation code for the person it was sent for. */
  KMS_MAIL_SETUP_KEY_ID: optional(z.string().min(1)),
  /** T-1017: the mail domain and the key behind address hashes (the gate's own); both or neither. Unset: the choice of address is not open. */
  JOB_MAIL_DOMAIN: optional(z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/)),
  JOB_MAIL_ADDRESS_KEY: optional(z.string().min(43).max(512)),
  /** The VAPID public key (base64url, 65-byte P-256 point), served to the browser to subscribe. Unset: push is off in the UI. */
  VAPID_PUBLIC_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{87}$/)),

  // Stripe group (T-508).
  STRIPE_SECRET_KEY: optional(z.string().regex(/^(rk|sk)_(test|live)_[A-Za-z0-9]{16,}$/)),
  STRIPE_WEBHOOK_SECRETS: optional(WebhookSecrets),
  /**
   * T-933: the Stripe Customer Portal configuration the app uses (payment methods, invoices and cancel on,
   * plan switching off, so the portal sells nothing). Not a secret. Unset: the app's portal answers 503
   * rather than fall back to the web configuration.
   */
  STRIPE_PORTAL_CONFIG_MOBILE: optional(z.string().regex(/^bpc_[A-Za-z0-9]{8,}$/)),

  /** Platform contact keys K_contact (T-604). Dev/test without it: an ephemeral key. */
  CONTACT_KEYS: optional(ContactKeys),
  /** K_notify (T-717): unsubscribe tokens and email suppression hashes, every retained version. */
  NOTIFY_KEYS: optional(VersionedKeys),
  /** K_email_fp (CO-24): fingerprints of account and contact emails, every retained version. */
  EMAIL_FINGERPRINT_KEYS: optional(VersionedKeys),

  /**
   * The shared KV store (T-709, ADR-0027; wired by T-810): rate limits, lockout, OAuth state and the
   * reveal budget, shared by every API task. `rediss://` with IAM auth outside dev and test; a plain
   * local Valkey only in dev and test. Unset in dev and test: a per-process memory store.
   */
  KV_URL: optional(z.string().regex(/^rediss?:\/\/[^\s]+$/)),
  /** HMAC key for stored keys (T-709 AC 5), its own secret. */
  KV_KEY_SECRET: optional(secret(32)),
  /** T-991: hashes sign-up codes; the admin console has the same one. Dev may leave it unset. */
  INVITE_CODE_KEY: optional(secret(32)),
  /** The API's IAM-enabled cache user (user id = user name). */
  KV_USER: optional(z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/)),
  KV_CACHE_NAME: optional(z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/)),

  /** T-863 D8: JSON with any of StartLimits' fields, for example `{"counts":80}`. Unset: doc 21's numbers. */
  START_LIMITS: z
    .string()
    .default('{}')
    .transform((raw, ctx): unknown => {
      try {
        return JSON.parse(raw);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'must be JSON' });
        return z.NEVER;
      }
    })
    .pipe(StartLimits),
});
export type BootConfig = Readonly<z.output<typeof BootSchema>>;

type Key = keyof z.input<typeof BootSchema>;

/** All-or-nothing integration groups. */
export const GROUPS = {
  workos: ['WORKOS_API_KEY', 'WORKOS_CLIENT_ID', 'WORKOS_COOKIE_PASSWORD'],
  storage: ['S3_QUARANTINE_BUCKET', 'S3_DOCUMENTS_BUCKET'],
  gmail: [
    'GOOGLE_OAUTH_CLIENT_ID',
    'GOOGLE_OAUTH_CLIENT_SECRET',
    'GMAIL_REDIRECT_URI',
    'GMAIL_PUSH_AUDIENCE',
    'GMAIL_PUSH_SERVICE_ACCOUNT',
    'GMAIL_PUSH_SUBSCRIPTION',
  ],
  stripe: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRETS'],
  kv: ['KV_URL', 'KV_KEY_SECRET'],
} as const satisfies Record<string, readonly Key[]>;
export type Group = keyof typeof GROUPS;

/** Variables staging and prod cannot run without (beyond the always-required ones), the shared
 * KV store (T-709) among them. The token signer is checked on its own (signerIssues). */
export const REQUIRED_OUTSIDE_DEV: readonly Key[] = [
  'AWS_REGION',
  'KMS_DATA_KEY_ID',
  ...GROUPS.workos,
  ...GROUPS.storage,
  'CONTACT_KEYS',
  'NOTIFY_KEYS',
  'EMAIL_FINGERPRINT_KEYS',
  // T-802: without it every visitor shares the web task's address (one rate and lockout bucket).
  'CLIENT_ASSERTION_KEYS',
  // T-810: without it each API task keeps its own rate limits, lockout and OAuth state.
  'KV_URL',
  'KV_KEY_SECRET',
];

export const isLocal = (env: Config['ENV']): boolean => env === 'dev' || env === 'test';

export function groupEnabled(cfg: BootConfig, group: Group): boolean {
  return GROUPS[group].every((k) => cfg[k as keyof BootConfig] !== undefined);
}

/** The shared KV store: IAM over TLS outside dev and test; a plain local Valkey only in dev and test. */
function kvIssues(cfg: BootConfig, has: (k: Key) => boolean): Issue[] {
  const url = cfg.KV_URL;
  if (url === undefined) return [];
  if (!url.startsWith('rediss://')) {
    return isLocal(cfg.ENV)
      ? []
      : [{ path: 'KV_URL', message: 'must be rediss:// (IAM over TLS) outside dev and test' }];
  }
  const issues: Issue[] = [];
  for (const k of ['KV_USER', 'KV_CACHE_NAME'] as const)
    if (!has(k)) issues.push({ path: k, message: 'is required with a rediss:// KV_URL' });
  if (!has('AWS_REGION'))
    issues.push({ path: 'AWS_REGION', message: 'is required with a rediss:// KV_URL' });
  return issues;
}

/** What prod must have or must not have, on top of the outside-dev rules. */
function prodIssues(has: (k: Key) => boolean): Issue[] {
  const issues: Issue[] = [];
  // The shared KV store is required by REQUIRED_OUTSIDE_DEV and kvIssues, as in staging.
  if (!has('AUTH_SIGNING_KMS_KEY_ID'))
    issues.push({ path: 'AUTH_SIGNING_KMS_KEY_ID', message: 'is required in prod' });
  if (!has('MOBILE_REDIRECT_URIS'))
    issues.push({
      path: 'MOBILE_REDIRECT_URIS',
      message: 'is required in prod: the app links, or none to keep mobile pairing off (T-902)',
    });
  if (has('AUTH_SIGNING_KEY_PEM'))
    issues.push({
      path: 'AUTH_SIGNING_KEY_PEM',
      message: 'is dev, test and staging only; prod signs with KMS',
    });
  return issues;
}

/** Outside dev and test one durable token signer, and never two: which one signs must be plain. */
function signerIssues(env: Config['ENV'], has: (k: Key) => boolean): Issue[] {
  const issues: Issue[] = [];
  const kms = has('AUTH_SIGNING_KMS_KEY_ID');
  const pem = has('AUTH_SIGNING_KEY_PEM');
  if (env === 'staging' && !kms && !pem)
    issues.push({
      path: 'AUTH_SIGNING_KMS_KEY_ID',
      message: 'is required outside dev and test (staging may use AUTH_SIGNING_KEY_PEM instead)',
    });
  if (env !== 'prod' && kms && pem)
    issues.push({ path: 'AUTH_SIGNING_KEY_PEM', message: 'cannot be set beside a KMS key' });
  if (kms && !has('AWS_REGION') && isLocal(env))
    issues.push({ path: 'AWS_REGION', message: 'is required with AUTH_SIGNING_KMS_KEY_ID' });
  if (!kms && has('AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS'))
    issues.push({
      path: 'AUTH_SIGNING_KMS_KEY_ID',
      message: 'is required with AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS',
    });
  return issues;
}

/** Each of the five auth secrets must be its own value. */
function distinctSecretIssues(cfg: BootConfig): Issue[] {
  const issues: Issue[] = [];
  const secrets = [
    'AUTH_GRANT_KEY',
    'AUTH_CSRF_KEY',
    'AUTH_CONTEXT_KEY',
    'AUTH_REFRESH_PEPPER',
    'AUTH_COUNTER_KEY',
  ] as const;
  const seen = new Map<string, string>();
  for (const k of secrets) {
    const other = seen.get(cfg[k]);
    if (other !== undefined) issues.push({ path: k, message: `must differ from ${other}` });
    seen.set(cfg[k], k);
  }
  return issues;
}

function crossChecks(raw: RawEnv, cfg: BootConfig): Issue[] {
  const issues: Issue[] = [
    ...groupIssues(raw, GROUPS),
    ...deploymentIssues(cfg.ENV, cfg.AUTOPILOT_ENV),
    ...localOnlyIssues(cfg.ENV, raw, ['LOCAL_KMS_SEED', 'AUTH_DEV_EMAIL', 'AUTH_DEV_USER_FILE']),
  ];
  const has = (k: Key) => raw[k] !== undefined && raw[k] !== '';
  if (has('AUTH_DEV_USER_FILE') && !has('AUTH_DEV_EMAIL'))
    issues.push({ path: 'AUTH_DEV_USER_FILE', message: 'needs AUTH_DEV_EMAIL' });
  if (has('DEV_OBJECT_DIR') && !has('FIXTURE_NETWORK_ORIGIN'))
    issues.push({ path: 'FIXTURE_NETWORK_ORIGIN', message: 'is required with DEV_OBJECT_DIR' });
  issues.push(...signerIssues(cfg.ENV, has));
  if (!isLocal(cfg.ENV)) {
    for (const k of REQUIRED_OUTSIDE_DEV)
      if (!has(k)) issues.push({ path: k, message: 'is required outside dev and test' });
    if (cfg.ENV === 'prod') issues.push(...prodIssues(has));
    if (cfg.AUTH_PROVIDER !== 'workos')
      issues.push({ path: 'AUTH_PROVIDER', message: 'must be workos outside dev and test' });
  } else if (cfg.AUTH_PROVIDER === 'workos') {
    if (has('AUTH_DEV_EMAIL'))
      issues.push({ path: 'AUTH_DEV_EMAIL', message: 'needs AUTH_PROVIDER=fake' });
    for (const k of GROUPS.workos)
      if (!has(k)) issues.push({ path: k, message: 'is required when AUTH_PROVIDER=workos' });
  }
  issues.push(...kvIssues(cfg, has));
  if (cfg.DB_IAM_AUTH !== undefined && !has('AWS_REGION'))
    issues.push({ path: 'AWS_REGION', message: 'is required with DB_IAM_AUTH' });
  const usesAws =
    has('KMS_DATA_KEY_ID') ||
    GROUPS.storage.some(has) ||
    has('KMS_CREDENTIALS_KEY_ID') ||
    has('KMS_IMPORT_KEY_ID') ||
    has('KMS_MAIL_COPY_KEY_ID') ||
    has('KMS_MAIL_SETUP_KEY_ID');
  if (usesAws && !has('AWS_REGION'))
    issues.push({ path: 'AWS_REGION', message: 'is required when a KMS key or bucket is set' });
  if (has('JOB_MAIL_DOMAIN') !== has('JOB_MAIL_ADDRESS_KEY'))
    issues.push({
      path: 'JOB_MAIL_ADDRESS_KEY',
      message: 'and JOB_MAIL_DOMAIN are set together or not at all',
    });
  if (has('JOB_MAIL_COPY_BUCKET') !== has('KMS_MAIL_COPY_KEY_ID'))
    issues.push({
      path: 'KMS_MAIL_COPY_KEY_ID',
      message: 'and JOB_MAIL_COPY_BUCKET are set together or not at all',
    });
  if (groupEnabled(cfg, 'gmail') && has('KMS_DATA_KEY_ID') && !has('KMS_CREDENTIALS_KEY_ID'))
    issues.push({ path: 'KMS_CREDENTIALS_KEY_ID', message: 'is required with Gmail on AWS KMS' });
  if (cfg.STRIPE_SECRET_KEY !== undefined) {
    const live = cfg.STRIPE_SECRET_KEY.includes('_live_');
    if (live !== (cfg.ENV === 'prod'))
      issues.push({
        path: 'STRIPE_SECRET_KEY',
        message: 'live keys only in prod, test keys elsewhere',
      });
  }
  issues.push(...distinctSecretIssues(cfg));
  return issues;
}

/**
 * Validates the whole environment. Throws ConfigError whose issues name variables only; the
 * caller prints them and exits non-zero (AC 3). Empty strings count as unset.
 */
export function loadBootConfig(env: RawEnv = process.env): BootConfig {
  return withSystemTestRefusal(env, () => parseBootEnv(BootSchema, env, crossChecks));
}

/** The HTTP subset buildApp needs. */
export function httpConfig(cfg: BootConfig): Config {
  const http = ConfigSchema.parse({
    ENV: cfg.ENV,
    HOST: cfg.HOST,
    PORT: String(cfg.PORT),
    TRUST_PROXY_HOPS: String(cfg.TRUST_PROXY_HOPS),
    WEB_ORIGIN: cfg.WEB_ORIGIN,
    EXTENSION_ORIGIN: cfg.EXTENSION_ORIGIN,
  });
  // Already parsed by the boot config; the HTTP app verifies the web's client assertions with them (T-802).
  return cfg.CLIENT_ASSERTION_KEYS === undefined
    ? http
    : { ...http, CLIENT_ASSERTION_KEYS: cfg.CLIENT_ASSERTION_KEYS };
}
