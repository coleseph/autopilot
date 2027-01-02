/** Worker boot environments for tests (T-701 part 1b). Secret-shaped values are built at runtime. */
const key32 = (fill: number) => `1:${Buffer.alloc(32, fill).toString('base64')}`;
/** Fake Stripe-shaped value, assembled at runtime so no key-shaped literal sits in the repo. */
export const fakeStripeKey = (mode: 'test' | 'live') => ['rk', mode, 'x'.repeat(24)].join('_');
const fakeApiKey = (name: string) => `${name}-`.padEnd(40, 'k');

export const DB_URL = 'postgres://autopilot@127.0.0.1:54329/autopilot_dev';

/** The smallest valid dev environment for a role: every stand-in. */
export const devEnv = (
  role: 'general' | 'privacy' | 'gmail' | 'crawl',
): Record<string, string> => ({
  ENV: 'dev',
  WORKER_ROLE: role,
  DATABASE_URL: DB_URL,
});

const AWS: Record<string, string> = {
  AWS_REGION: 'us-east-1',
  S3_QUARANTINE_BUCKET: 'autopilot-staging-quarantine',
  S3_DOCUMENTS_BUCKET: 'autopilot-staging-documents',
};

/** The gmail role's settings (CO-18): the only role that holds them. */
export const GMAIL_ENV: Record<string, string> = {
  KMS_CREDENTIALS_KEY_ID: 'alias/autopilot/staging/credentials',
  GOOGLE_OAUTH_CLIENT_ID: 'client-0123456789',
  GOOGLE_OAUTH_CLIENT_SECRET: fakeApiKey('google'),
  GMAIL_REDIRECT_URI: 'https://staging.autopilot.example/v1/inbox/callback',
  GMAIL_PUSH_TOPIC: 'projects/autopilot-staging/topics/gmail',
};

/** T-759: the cloud runner's launcher settings, as infra sets them where the lane is deployed. */
export const AUTO_RUNNER_ENV: Record<string, string> = {
  AUTO_RUNNER_CLUSTER: 'autopilot-staging',
  AUTO_RUNNER_TASK_DEFINITION: 'autopilot-staging-auto-runner',
  AUTO_RUNNER_SUBNETS: JSON.stringify({
    greenhouse: ['subnet-0a1b2c3d4e5f60001'],
    lever: ['subnet-0a1b2c3d4e5f60002'],
    ashby: ['subnet-0a1b2c3d4e5f60003'],
  }),
  AUTO_RUNNER_SECURITY_GROUP: 'sg-0a1b2c3d4e5f60004',
  AUTO_RUNNER_HANDOFF_BUCKET: 'autopilot-staging-runner-handoff',
  AUTO_RUNNER_KMS_KEY_ID: 'alias/autopilot/staging/secrets',
};

/** A complete staging environment for a role, every integration on. */
export const stagingEnv = (role: 'general' | 'privacy' | 'gmail'): Record<string, string> =>
  role === 'gmail'
    ? {
        ENV: 'staging',
        AUTOPILOT_ENV: 'staging',
        WORKER_ROLE: role,
        DATABASE_URL: DB_URL,
        WEB_ORIGIN: 'https://staging.autopilot.example',
        AWS_REGION: 'us-east-1',
        LLM_MODE: 'live',
        LLM_ALLOW_LIVE: '1',
        LLM_DAILY_CEILING_USD: '25',
        ANTHROPIC_API_KEY: fakeApiKey('anthropic'),
        ...GMAIL_ENV,
      }
    : {
        ENV: 'staging',
        AUTOPILOT_ENV: 'staging',
        WORKER_ROLE: role,
        DATABASE_URL: DB_URL,
        WEB_ORIGIN: 'https://staging.autopilot.example',
        ...AWS,
        ...(role === 'general'
          ? {
              LLM_MODE: 'live',
              LLM_ALLOW_LIVE: '1',
              LLM_DAILY_CEILING_USD: '25',
              ANTHROPIC_API_KEY: fakeApiKey('anthropic'),
              VOYAGE_API_KEY: fakeApiKey('voyage'),
              CONTACT_KEYS: key32(7),
              CLAMD_HOST: 'clamd.autopilot.internal',
              CLAMD_PORT: '3310',
              KMS_OBJECTS_KEY_ID: 'alias/autopilot/staging/objects',
              KMS_IMPORT_KEY_ID: 'alias/autopilot/staging/import',
              RESUME_EXTRACT_FUNCTION: 'autopilot-staging-resume-extract',
              AUDIT_EXPORT_BUCKET: 'autopilot-staging-audit-export',
              KMS_AUDIT_EXPORT_KEY_ID: 'alias/autopilot/staging/auditexport',
              STRIPE_SECRET_KEY: fakeStripeKey('test'),
              STRIPE_BILLING_HMAC_KEYS: key32(9),
              KMS_NOTIFY_KEY_ID: 'alias/autopilot/staging/notify',
              NOTIFY_KEYS: key32(5),
              SES_FROM_ADDRESS: 'notify@mail.staging.autopilot.example',
              SES_CONFIGURATION_SET: 'autopilot-staging-notify',
              NOTIFY_EVENTS_QUEUE_URL:
                'https://sqs.us-east-1.amazonaws.com/111111111111/autopilot-staging-notify-events',
              NOTIFY_VAPID_SECRET_ID: 'autopilot/staging/notify-vapid',
              ...AUTO_RUNNER_ENV,
            }
          : {
              KMS_DATA_KEY_ID: 'alias/autopilot/staging/data',
              KMS_SHARED_COPIES_KEY_ID: 'alias/autopilot/staging/sharedcopies',
              KMS_CREDENTIALS_KEY_ID: 'alias/autopilot/staging/credentials',
              WORKOS_API_KEY: fakeApiKey('workos'),
              S3_TRACES_BUCKET: 'autopilot-staging-traces',
              DELETION_LEDGER_BUCKET: 'autopilot-staging-deletion-ledger',
              STRIPE_SECRET_KEY: fakeStripeKey('test'),
              STRIPE_BILLING_HMAC_KEYS: key32(9),
              BREAKGLASS_REVIEW_FUNCTION: 'autopilot-staging-breakglass-review',
              BREAKGLASS_DB_LOG_GROUP: '/aws/rds/instance/autopilot-staging/postgresql',
            }),
      };
