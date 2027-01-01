/** T-701 boot config: required variables, all-or-nothing groups, prod rules, value-free errors. */
import { ConfigError } from '@autopilot/config';
import { describe, expect, it } from 'vitest';
import { GROUPS, loadBootConfig, REQUIRED_OUTSIDE_DEV, httpConfig } from './config';
import { formatConfigError } from './main';

const k = (name: string) => `${name}-`.padEnd(40, 'k');

/** The smallest valid dev environment (fake auth, every fallback). */
const DEV_ENV: Record<string, string> = {
  ENV: 'dev',
  DATABASE_URL: 'postgres://autopilot@127.0.0.1:54329/autopilot_dev',
  API_ORIGIN: 'http://localhost:8080',
  AUTH_PROVIDER: 'fake',
  AUTH_GRANT_KEY: k('grant'),
  AUTH_CSRF_KEY: k('csrf'),
  AUTH_CONTEXT_KEY: k('context'),
  AUTH_REFRESH_PEPPER: k('pepper'),
  AUTH_COUNTER_KEY: k('counter'),
};

/** Fake Stripe-shaped values, assembled at runtime so no key-shaped literal sits in the repo. */
const fakeStripeKey = (mode: 'test' | 'live') => ['rk', mode, 'x'.repeat(24)].join('_');
const FAKE_WEBHOOK_SECRET = ['whsec', 'y'.repeat(24)].join('_');

const PEM = '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n';
const CONTACT = `1:${Buffer.alloc(32, 7).toString('base64')}`;

const STAGING_ENV: Record<string, string> = {
  ...DEV_ENV,
  ENV: 'staging',
  AUTOPILOT_ENV: 'staging',
  AUTH_PROVIDER: 'workos',
  WORKOS_API_KEY: 'sk_example_0123456789abcdef',
  WORKOS_CLIENT_ID: 'client_0123456789',
  WORKOS_COOKIE_PASSWORD: k('cookie'),
  AUTH_SIGNING_KEY_PEM: PEM,
  AWS_REGION: 'us-east-1',
  KMS_DATA_KEY_ID: 'alias/autopilot/prod/data',
  S3_QUARANTINE_BUCKET: 'autopilot-prod-quarantine',
  S3_DOCUMENTS_BUCKET: 'autopilot-prod-documents',
  CONTACT_KEYS: CONTACT,
  NOTIFY_KEYS: CONTACT,
  EMAIL_FINGERPRINT_KEYS: CONTACT,
  CLIENT_ASSERTION_KEYS: CONTACT,
  // T-810: the shared KV store, IAM over TLS (ElastiCache Serverless for Valkey).
  KV_URL: 'rediss://autopilot-staging-kv-abc123.serverless.use1.cache.amazonaws.com:6379',
  KV_KEY_SECRET: k('kv'),
  KV_USER: 'autopilot-staging-api',
  KV_CACHE_NAME: 'autopilot-staging-kv',
};

/** Prod with everything staging has, minus the PEM signer (prod must sign with KMS). */
const PROD_ENV: Record<string, string | undefined> = {
  ...STAGING_ENV,
  ENV: 'prod',
  AUTOPILOT_ENV: 'prod',
  AUTH_SIGNING_KEY_PEM: undefined,
  MOBILE_REDIRECT_URIS: 'none',
};

function issues(env: Record<string, string | undefined>): { path: string; message: string }[] {
  try {
    loadBootConfig(env);
  } catch (e) {
    if (e instanceof ConfigError) return [...e.issues];
    throw e;
  }
  return [];
}
const paths = (env: Record<string, string | undefined>) => issues(env).map((i) => i.path);

describe('loadBootConfig (T-701)', () => {
  it('accepts the minimal dev environment and the full staging environment', () => {
    expect(loadBootConfig(DEV_ENV).AUTH_PROVIDER).toBe('fake');
    const staging = loadBootConfig(STAGING_ENV);
    expect(staging.CONTACT_KEYS?.[0]?.version).toBe(1);
    expect(staging.CONTACT_KEYS?.[0]?.key).toHaveLength(32);
    expect(httpConfig(staging)).toMatchObject({ ENV: 'staging', PORT: 8080 });
  });

  it('accepts full prod settings, and refuses prod without a KMS key id or with a PEM (T-890 AC 1)', () => {
    const kms = { ...PROD_ENV, AUTH_SIGNING_KMS_KEY_ID: 'alias/autopilot/prod/token' };
    expect(issues(kms)).toEqual([]);
    expect(loadBootConfig(kms).ENV).toBe('prod');
    expect(issues(PROD_ENV)).toEqual([
      { path: 'AUTH_SIGNING_KMS_KEY_ID', message: 'is required in prod' },
    ]);
    expect(paths({ ...PROD_ENV, AUTH_SIGNING_KEY_PEM: PEM })).toContain('AUTH_SIGNING_KEY_PEM');
    expect(paths({ ...kms, AUTH_SIGNING_KEY_PEM: PEM })).toEqual(['AUTH_SIGNING_KEY_PEM']);
  });

  it('refuses prod without the shared KV store, whole and over TLS (T-890 AC 1)', () => {
    const kms = { ...PROD_ENV, AUTH_SIGNING_KMS_KEY_ID: 'alias/autopilot/prod/token' };
    expect(paths({ ...kms, KV_URL: undefined, KV_KEY_SECRET: undefined })).toEqual([
      'KV_URL',
      'KV_KEY_SECRET',
    ]);
    for (const name of ['KV_URL', 'KV_KEY_SECRET', 'KV_USER', 'KV_CACHE_NAME'])
      expect(paths({ ...kms, [name]: undefined })).toContain(name);
    expect(paths({ ...kms, KV_URL: 'redis://127.0.0.1:6379' })).toContain('KV_URL');
  });

  it('T-890: staging signs with KMS or a PEM, exactly one of them', () => {
    const kms = { AUTH_SIGNING_KMS_KEY_ID: 'alias/autopilot/dev/token-signing-1' };
    const none = { ...STAGING_ENV, AUTH_SIGNING_KEY_PEM: undefined };
    expect(paths(none)).toEqual(['AUTH_SIGNING_KMS_KEY_ID']);
    expect(paths({ ...none, ...kms })).toEqual([]);
    expect(paths({ ...STAGING_ENV, ...kms })).toEqual(['AUTH_SIGNING_KEY_PEM']);
  });

  it('T-890: the other published keys are a list, and need the key that signs', () => {
    const list = { AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS: 'alias/a, alias/b' };
    const kms = { ...PROD_ENV, AUTH_SIGNING_KMS_KEY_ID: 'alias/c' };
    expect(loadBootConfig({ ...kms, ...list }).AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS).toEqual([
      'alias/a',
      'alias/b',
    ]);
    expect(paths({ ...kms, AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS: 'a,,b' })).toEqual([
      'AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS.1',
    ]);
    expect(paths({ ...DEV_ENV, ...list })).toEqual(['AUTH_SIGNING_KMS_KEY_ID']);
    expect(paths({ ...DEV_ENV, AUTH_SIGNING_KMS_KEY_ID: 'alias/c' })).toEqual(['AWS_REGION']);
  });

  it('T-902: prod must name its app links or say none, and none keeps mobile pairing off', () => {
    const kms = { ...PROD_ENV, AUTH_SIGNING_KMS_KEY_ID: 'alias/autopilot/prod/token' };
    expect(paths({ ...kms, MOBILE_REDIRECT_URIS: undefined })).toContain('MOBILE_REDIRECT_URIS');
    expect(paths({ ...kms, MOBILE_REDIRECT_URIS: '' })).toContain('MOBILE_REDIRECT_URIS');
    expect(paths(kms)).not.toContain('MOBILE_REDIRECT_URIS');
    expect(
      loadBootConfig({ ...STAGING_ENV, MOBILE_REDIRECT_URIS: 'none' }).MOBILE_REDIRECT_URIS,
    ).toEqual([]);
    expect(
      loadBootConfig({
        ...STAGING_ENV,
        MOBILE_REDIRECT_URIS: 'https://app.example.test/m/callback',
      }).MOBILE_REDIRECT_URIS,
    ).toEqual(['https://app.example.test/m/callback']);
    // Staging may leave it unset (off), as before.
    expect(paths({ ...STAGING_ENV, MOBILE_REDIRECT_URIS: undefined })).not.toContain(
      'MOBILE_REDIRECT_URIS',
    );
  });

  it.each(['DATABASE_URL', 'API_ORIGIN', 'AUTH_GRANT_KEY', 'AUTH_COUNTER_KEY'])(
    'names a missing %s',
    (name) => {
      const env = { ...DEV_ENV, [name]: undefined };
      expect(issues(env)).toContainEqual({ path: name, message: 'is required' });
    },
  );

  it('takes the dev:stack local KMS seed in dev and refuses it outside dev and test', () => {
    const seed = Buffer.alloc(32, 7).toString('base64');
    expect(loadBootConfig({ ...DEV_ENV, LOCAL_KMS_SEED: seed }).LOCAL_KMS_SEED).toHaveLength(32);
    expect(paths({ ...DEV_ENV, LOCAL_KMS_SEED: 'short' })).toEqual(['LOCAL_KMS_SEED']);
    expect(paths({ ...STAGING_ENV, LOCAL_KMS_SEED: seed })).toEqual(['LOCAL_KMS_SEED']);
    // T-810: the system test's user file is local only, and only with the dev sign-in.
    expect(paths({ ...STAGING_ENV, AUTH_DEV_USER_FILE: '/tmp/user' })).toContain(
      'AUTH_DEV_USER_FILE',
    );
    expect(paths({ ...DEV_ENV, AUTH_DEV_USER_FILE: '/tmp/user' })).toContain('AUTH_DEV_USER_FILE');
  });

  it('treats an empty string as unset', () => {
    expect(issues({ ...DEV_ENV, DATABASE_URL: '' })).toContainEqual({
      path: 'DATABASE_URL',
      message: 'is required',
    });
  });

  it('T-702: refuses a bucket name with a dot, which breaks virtual-hosted TLS', () => {
    for (const name of ['S3_DOCUMENTS_BUCKET', 'S3_QUARANTINE_BUCKET'])
      expect(paths({ ...STAGING_ENV, [name]: 'autopilot.prod.documents' })).toContain(name);
    expect(issues({ ...STAGING_ENV, S3_DOCUMENTS_BUCKET: 'autopilot-prod-documents' })).toEqual([]);
  });

  it('never echoes a value, even a malformed secret', () => {
    const marker = 'leak-marker-9f3c';
    const env = {
      ...DEV_ENV,
      AUTH_GRANT_KEY: marker,
      DATABASE_URL: `not a url ${marker}`,
      CONTACT_KEYS: `x:${marker}`,
      STRIPE_SECRET_KEY: `sk_${marker}`,
      ENV: marker,
    };
    let err: unknown;
    try {
      loadBootConfig(env);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const text = `${(err as Error).message}\n${formatConfigError(err as ConfigError)}`;
    expect(text).not.toContain(marker);
    expect(text).toContain('AUTH_GRANT_KEY is malformed');
    expect(text).toContain('DATABASE_URL is malformed');
  });

  it.each(Object.entries(GROUPS))('group %s is all-or-nothing', (_name, keys) => {
    const [first, ...rest] = keys;
    const env = {
      ...DEV_ENV,
      AWS_REGION: 'us-east-1',
      // A rediss:// KV_URL also needs its IAM settings (T-810), so dev takes the local form here.
      [first]:
        first === 'KV_URL' ? 'redis://127.0.0.1:6390/9' : (STAGING_ENV[first] ?? sample(first)),
    };
    expect(paths(env)).toEqual(rest);
  });

  it('requires real infrastructure outside dev and test', () => {
    for (const name of REQUIRED_OUTSIDE_DEV) {
      const env = { ...STAGING_ENV, [name]: undefined };
      expect(paths(env)).toContain(name);
    }
    expect(paths({ ...STAGING_ENV, AUTH_PROVIDER: 'fake' })).toContain('AUTH_PROVIDER');
    expect(paths({ ...STAGING_ENV, AUTOPILOT_ENV: undefined })).toContain('AUTOPILOT_ENV');
  });

  it('hands the client-assertion keys to the HTTP app, or every assertion is ignored (T-802)', () => {
    const boot = loadBootConfig({ ...STAGING_ENV, CLIENT_ASSERTION_KEYS: CONTACT });
    expect(httpConfig(boot).CLIENT_ASSERTION_KEYS).toHaveLength(1);
    expect(httpConfig(loadBootConfig(DEV_ENV)).CLIENT_ASSERTION_KEYS).toBeUndefined();
  });

  it('refuses a CLIENT_ASSERTION_KEYS entry that does not parse, so a typo cannot leave prod unsigned (T-802)', () => {
    const good = CONTACT;
    expect(paths({ ...STAGING_ENV, CLIENT_ASSERTION_KEYS: good })).toEqual([]);
    for (const bad of [
      '1:c2hvcnQ=', // a short key
      `10000:${good.split(':')[1] ?? ''}`, // a five-digit version
      `x:${good.split(':')[1] ?? ''}`, // a non-numeric version
      `${good},1:c2hvcnQ=`, // one good entry and one short one
      '',
    ])
      expect(paths({ ...STAGING_ENV, CLIENT_ASSERTION_KEYS: bad }), bad).toContain(
        'CLIENT_ASSERTION_KEYS',
      );
  });

  it('requires ENV and AUTOPILOT_ENV to agree', () => {
    expect(paths({ ...DEV_ENV, AUTOPILOT_ENV: 'prod' })).toEqual(['AUTOPILOT_ENV']);
  });

  it('allows Stripe live keys only in prod', () => {
    const stripe = {
      STRIPE_SECRET_KEY: fakeStripeKey('live'),
      STRIPE_WEBHOOK_SECRETS: FAKE_WEBHOOK_SECRET,
    };
    expect(paths({ ...DEV_ENV, ...stripe })).toEqual(['STRIPE_SECRET_KEY']);
    expect(paths({ ...STAGING_ENV, ...stripe })).toEqual(['STRIPE_SECRET_KEY']);
    expect(paths({ ...PROD_ENV, ...stripe })).not.toContain('STRIPE_SECRET_KEY');
    expect(paths({ ...PROD_ENV, ...stripe, STRIPE_SECRET_KEY: fakeStripeKey('test') })).toContain(
      'STRIPE_SECRET_KEY',
    );
  });

  it('refuses reusing one secret for two auth keys', () => {
    expect(paths({ ...DEV_ENV, AUTH_CSRF_KEY: DEV_ENV['AUTH_GRANT_KEY'] ?? '' })).toEqual([
      'AUTH_CSRF_KEY',
    ]);
  });

  it('needs a region whenever AWS resources are named', () => {
    expect(paths({ ...DEV_ENV, KMS_DATA_KEY_ID: 'alias/x' })).toEqual(['AWS_REGION']);
  });

  it('needs the credentials key for Gmail on AWS KMS', () => {
    const gmail = {
      GOOGLE_OAUTH_CLIENT_ID: 'client-0123456789',
      GOOGLE_OAUTH_CLIENT_SECRET: k('google'),
      GMAIL_REDIRECT_URI: 'https://app.example.com/settings/inbox/callback',
      GMAIL_PUSH_AUDIENCE: 'https://api.example.com/v1/webhooks/gmail',
      GMAIL_PUSH_SERVICE_ACCOUNT: 'push@example.iam.gserviceaccount.com',
      GMAIL_PUSH_SUBSCRIPTION: 'projects/p/subscriptions/s',
    };
    expect(paths({ ...STAGING_ENV, ...gmail })).toEqual(['KMS_CREDENTIALS_KEY_ID']);
    expect(paths({ ...STAGING_ENV, ...gmail, KMS_CREDENTIALS_KEY_ID: 'alias/c' })).toEqual([]);
    expect(paths({ ...DEV_ENV, ...gmail })).toEqual([]); // local KMS makes its own key
  });
});

function sample(key: string): string {
  const samples: Record<string, string> = {
    GOOGLE_OAUTH_CLIENT_ID: 'client-0123456789',
    STRIPE_SECRET_KEY: fakeStripeKey('test'),
  };
  return samples[key] ?? 'x';
}

describe('T-810 shared KV store', () => {
  const local = 'redis://127.0.0.1:6390/9';
  it('takes a plain local Valkey in dev and test, and runs without one there', () => {
    expect(loadBootConfig({ ...DEV_ENV, KV_URL: local, KV_KEY_SECRET: k('kv') }).KV_URL).toBe(
      local,
    );
    expect(
      loadBootConfig({ ...DEV_ENV, ENV: 'test', KV_URL: local, KV_KEY_SECRET: k('kv') }).KV_URL,
    ).toBe(local);
    expect(loadBootConfig(DEV_ENV).KV_URL).toBeUndefined();
  });

  it('needs the key secret with the url, and a 32-byte one', () => {
    expect(paths({ ...DEV_ENV, KV_URL: local })).toEqual(['KV_KEY_SECRET']);
    expect(paths({ ...DEV_ENV, KV_URL: local, KV_KEY_SECRET: 'short' })).toEqual(['KV_KEY_SECRET']);
  });

  it.each(['staging', 'prod'] as const)(
    'refuses a plain or non-TLS url in %s: the store is IAM over TLS there',
    (env) => {
      const base = env === 'prod' ? PROD_ENV : STAGING_ENV;
      for (const url of [local, 'redis://kv.internal:6379'])
        expect(issues({ ...base, KV_URL: url })).toContainEqual({
          path: 'KV_URL',
          message: 'must be rediss:// (IAM over TLS) outside dev and test',
        });
    },
  );

  it('needs the IAM user, cache name and region with a rediss:// url', () => {
    for (const name of ['KV_USER', 'KV_CACHE_NAME', 'AWS_REGION'])
      expect(issues({ ...STAGING_ENV, [name]: undefined })).toContainEqual({
        path: name,
        message: 'is required with a rediss:// KV_URL',
      });
  });

  it('is required in staging and prod', () => {
    expect(paths({ ...STAGING_ENV, KV_URL: undefined, KV_KEY_SECRET: undefined })).toEqual([
      'KV_URL',
      'KV_KEY_SECRET',
    ]);
    expect(
      paths({
        ...PROD_ENV,
        AUTH_SIGNING_KMS_KEY_ID: 'alias/autopilot/prod/token',
        KV_URL: undefined,
        KV_KEY_SECRET: undefined,
      }),
    ).toEqual(['KV_URL', 'KV_KEY_SECRET']);
  });
});

describe('T-728 system-test settings', () => {
  const FIXTURE = 'http://127.0.0.1:4100';
  it('takes the fixture network in dev', () => {
    expect(
      loadBootConfig({ ...DEV_ENV, FIXTURE_NETWORK_ORIGIN: FIXTURE }).FIXTURE_NETWORK_ORIGIN,
    ).toBe(FIXTURE);
  });
  it('refuses it as malformed unless literal loopback', () => {
    expect(paths({ ...DEV_ENV, FIXTURE_NETWORK_ORIGIN: 'http://localhost:4100' })).toEqual([
      'FIXTURE_NETWORK_ORIGIN',
    ]);
  });
  it('refuses every setting in dev when the process looks deployed (ENV defaults to dev)', () => {
    const env = {
      ...DEV_ENV,
      FIXTURE_NETWORK_ORIGIN: FIXTURE,
      DEV_OBJECT_DIR: '/tmp/x',
      ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/x',
    };
    expect(paths(env)).toEqual(['FIXTURE_NETWORK_ORIGIN', 'DEV_OBJECT_DIR']);
    expect(
      paths({ ...env, ECS_CONTAINER_METADATA_URI_V4: undefined, NODE_ENV: 'production' }),
    ).toEqual(['FIXTURE_NETWORK_ORIGIN', 'DEV_OBJECT_DIR']);
  });
  it('refuses them in staging', () => {
    expect(paths({ ...STAGING_ENV, SCHEDULE_SCALE: '600' })).toContain('SCHEDULE_SCALE');
  });
});

describe('T-728 dev object directory', () => {
  it('needs the fixture network origin, which serves its presigned URLs', () => {
    expect(paths({ ...DEV_ENV, DEV_OBJECT_DIR: '/tmp/objs' })).toEqual(['FIXTURE_NETWORK_ORIGIN']);
    expect(
      loadBootConfig({
        ...DEV_ENV,
        DEV_OBJECT_DIR: '/tmp/objs',
        FIXTURE_NETWORK_ORIGIN: 'http://127.0.0.1:4100',
      }).DEV_OBJECT_DIR,
    ).toBe('/tmp/objs');
  });
});

describe('T-1017 the job mail address key', () => {
  const PLANTED = 'planted-address-key-'.repeat(3);
  it('needs the domain and the key together, and an error never shows the key', () => {
    let text = '';
    try {
      loadBootConfig({ ...DEV_ENV, JOB_MAIL_ADDRESS_KEY: PLANTED });
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      text = formatConfigError(err as ConfigError);
    }
    expect(text).toContain('JOB_MAIL_DOMAIN');
    expect(text).not.toContain(PLANTED);
  });

  it('a key that is too short is named by its variable, and its value stays out of the error', () => {
    let text = '';
    try {
      loadBootConfig({
        ...DEV_ENV,
        JOB_MAIL_DOMAIN: 'replies.example.test',
        JOB_MAIL_ADDRESS_KEY: 'planted-short',
      });
    } catch (err) {
      text = formatConfigError(err as ConfigError);
    }
    expect(text).toContain('JOB_MAIL_ADDRESS_KEY');
    expect(text).not.toContain('planted-short');
  });

  it('both set is accepted', () => {
    expect(() =>
      loadBootConfig({
        ...DEV_ENV,
        JOB_MAIL_DOMAIN: 'replies.example.test',
        JOB_MAIL_ADDRESS_KEY: PLANTED,
      }),
    ).not.toThrow();
  });
});
