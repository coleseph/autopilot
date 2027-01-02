/** T-701 part 1b worker boot config: role requirements, groups, prod refusal, value-free errors. */
import { ConfigError, formatConfigError } from '@autopilot/config';
import { describe, expect, it } from 'vitest';
import {
  AUTO_RUNNER_ENV,
  devEnv,
  fakeStripeKey,
  GMAIL_ENV,
  stagingEnv,
} from './__fixtures__/env.js';
import { loadWorkerConfig, ROLE_REQUIRED_OUTSIDE_DEV, WORKER_GROUPS } from './config.js';

const issuesOf = (env: Record<string, string | undefined>) => {
  try {
    loadWorkerConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.issues;
    throw err;
  }
  return [];
};
const paths = (env: Record<string, string | undefined>) => issuesOf(env).map((i) => i.path);

describe('worker boot config (T-701 AC 3)', () => {
  it('a dev worker needs only the role and the database', () => {
    for (const role of ['general', 'privacy'] as const) {
      const cfg = loadWorkerConfig(devEnv(role));
      expect(cfg.WORKER_ROLE).toBe(role);
      expect(cfg.HEALTH_PORT).toBe(8081);
    }
  });

  it('takes the dev:stack local KMS seed in dev and refuses it outside dev and test', () => {
    const seed = Buffer.alloc(32, 7).toString('base64');
    expect(
      loadWorkerConfig({ ...devEnv('privacy'), LOCAL_KMS_SEED: seed }).LOCAL_KMS_SEED,
    ).toHaveLength(32);
    expect(paths({ ...stagingEnv('privacy'), LOCAL_KMS_SEED: seed })).toEqual(['LOCAL_KMS_SEED']);
  });

  it('WORKER_ROLE has no default', () => {
    expect(paths({ ...devEnv('general'), WORKER_ROLE: undefined })).toEqual(['WORKER_ROLE']);
    expect(paths({ ...devEnv('general'), WORKER_ROLE: 'admin' })).toEqual(['WORKER_ROLE']);
  });

  it('a complete staging environment passes for each role', () => {
    expect(issuesOf(stagingEnv('general'))).toEqual([]);
    expect(issuesOf(stagingEnv('privacy'))).toEqual([]);
    expect(issuesOf(stagingEnv('gmail'))).toEqual([]);
  });

  it.each(['general', 'privacy', 'gmail'] as const)(
    'staging %s refuses every missing role requirement, by name',
    (role) => {
      for (const k of ROLE_REQUIRED_OUTSIDE_DEV[role]) {
        if (k === 'WEB_ORIGIN') continue; // has a default; checked for https below
        expect(paths({ ...stagingEnv(role), [k]: undefined }), k).toContain(k);
      }
    },
  );

  it('outside dev the general role must call the models live', () => {
    expect(paths({ ...stagingEnv('general'), LLM_MODE: 'replay' })).toContain('LLM_MODE');
    expect(paths({ ...stagingEnv('general'), LLM_ALLOW_LIVE: undefined })).toContain(
      'LLM_ALLOW_LIVE',
    );
    expect(paths({ ...devEnv('general'), LLM_MODE: 'record' })).toContain('LLM_MODE');
  });

  it('the live transport needs a daily ceiling of at most $1,000 (T-980 AC 3)', () => {
    expect(paths({ ...stagingEnv('general'), LLM_DAILY_CEILING_USD: undefined })).toContain(
      'LLM_DAILY_CEILING_USD',
    );
    for (const bad of ['0', '-5', '1000.01', 'many'])
      expect(paths({ ...stagingEnv('general'), LLM_DAILY_CEILING_USD: bad }), bad).toContain(
        'LLM_DAILY_CEILING_USD',
      );
    expect(paths({ ...stagingEnv('general'), LLM_DAILY_CEILING_USD: '400' })).not.toContain(
      'LLM_DAILY_CEILING_USD',
    );
  });

  it('groups are all-or-nothing', () => {
    const full = stagingEnv('general');
    const privacy = stagingEnv('privacy');
    const gmail = stagingEnv('gmail');
    // The staging fixture leaves board crawling off; give the crawl group a value here.
    const crawl: Record<string, string> = { CRAWL_KV_URL: 'redis://127.0.0.1:6379' };
    for (const [group, keys] of Object.entries(WORKER_GROUPS)) {
      const [first, ...rest] = keys;
      const value = full[first] ?? privacy[first] ?? gmail[first] ?? crawl[first];
      const role = group === 'gmail' ? 'gmail' : 'general';
      const out = paths({ ...devEnv(role), AWS_REGION: 'us-east-1', [first]: value });
      for (const k of rest) expect(out).toContain(k);
    }
  });

  it('T-759: the runner launcher is for the general role, with subnets for every hiring system and no other', () => {
    expect(paths(stagingEnv('general'))).toEqual([]);
    expect(paths({ ...stagingEnv('privacy'), ...AUTO_RUNNER_ENV }).sort()).toEqual(
      Object.keys(AUTO_RUNNER_ENV).sort(),
    );
    const subnets = (v: unknown) =>
      paths({ ...stagingEnv('general'), AUTO_RUNNER_SUBNETS: JSON.stringify(v) });
    const ok = {
      greenhouse: ['subnet-0a1b2c3d'],
      lever: ['subnet-0a1b2c3e'],
      ashby: ['subnet-0a1b2c3f'],
    };
    expect(subnets(ok)).toEqual([]);
    expect(subnets({ greenhouse: ok.greenhouse, lever: ok.lever })).toEqual([
      'AUTO_RUNNER_SUBNETS',
    ]);
    expect(subnets({ ...ok, ashby: [] })).toEqual(['AUTO_RUNNER_SUBNETS']);
    expect(subnets({ ...ok, workday: ['subnet-0a1b2c40'] })).toEqual(['AUTO_RUNNER_SUBNETS']);
    expect(subnets({ ...ok, lever: ['10.31.1.0/24'] })).toEqual(['AUTO_RUNNER_SUBNETS']);
    expect(paths({ ...stagingEnv('general'), AUTO_RUNNER_SUBNETS: 'not json' })).toEqual([
      'AUTO_RUNNER_SUBNETS',
    ]);
  });

  it('the crawl store is IAM over TLS outside dev and test (T-703 part 2b)', () => {
    const secret = 'k'.repeat(32);
    const tls = {
      CRAWL_KV_URL: 'rediss://autopilot-staging-kv.example.cache.amazonaws.com:6379',
      CRAWL_KV_KEY_SECRET: secret,
    };
    expect(paths({ ...stagingEnv('general'), ...tls })).toEqual([
      'CRAWL_KV_USER',
      'CRAWL_KV_CACHE_NAME',
    ]);
    expect(
      issuesOf({
        ...stagingEnv('general'),
        ...tls,
        CRAWL_KV_USER: 'autopilot-staging-workers',
        CRAWL_KV_CACHE_NAME: 'autopilot-staging-kv',
      }),
    ).toEqual([]);
    const plain = { CRAWL_KV_URL: 'redis://10.0.0.5:6379', CRAWL_KV_KEY_SECRET: secret };
    expect(paths({ ...stagingEnv('general'), ...plain })).toEqual(['CRAWL_KV_URL']);
    expect(issuesOf({ ...devEnv('general'), ...plain })).toEqual([]);
    expect(paths({ ...devEnv('general'), CRAWL_KV_KEY_SECRET: 'short' })).toContain(
      'CRAWL_KV_KEY_SECRET',
    );
  });

  it('prod takes the privacy role once every deletion hook has its key (T-701 1e)', () => {
    const env = {
      ...stagingEnv('privacy'),
      ENV: 'prod',
      AUTOPILOT_ENV: 'prod',
      STRIPE_SECRET_KEY: fakeStripeKey('live'),
    };
    expect(issuesOf(env)).toEqual([]);
    for (const k of ['WORKOS_API_KEY', 'KMS_CREDENTIALS_KEY_ID', 'STRIPE_SECRET_KEY'])
      expect(paths({ ...env, [k]: undefined }), k).toContain(k);
  });

  it('the privacy role is not held to the Gmail sync or Stripe billing groups', () => {
    const env = { ...stagingEnv('privacy'), STRIPE_BILLING_HMAC_KEYS: undefined };
    expect(issuesOf({ ...env, GOOGLE_OAUTH_CLIENT_ID: 'client-0123456789' })).toEqual([]);
  });

  it('the Gmail settings and the credentials key belong to the gmail role only (CO-18)', () => {
    const general = { ...stagingEnv('general'), ...GMAIL_ENV };
    expect(paths(general).sort()).toEqual(Object.keys(GMAIL_ENV).sort());
    for (const k of Object.keys(GMAIL_ENV))
      expect(issuesOf(general).find((i) => i.path === k)?.message).toBe(
        'is for the gmail role only (CO-18)',
      );
    // The gmail role calls the classifier and embeds nothing: no Voyage key, but live outside dev.
    expect(issuesOf(stagingEnv('gmail'))).toEqual([]);
    expect(paths({ ...stagingEnv('gmail'), LLM_MODE: 'replay' })).toContain('LLM_MODE');
    expect(paths({ ...stagingEnv('gmail'), ANTHROPIC_API_KEY: undefined })).toContain(
      'ANTHROPIC_API_KEY',
    );
  });

  it('live Stripe keys only in prod; AUTOPILOT_ENV must equal ENV', () => {
    expect(paths({ ...stagingEnv('general'), STRIPE_SECRET_KEY: fakeStripeKey('live') })).toEqual([
      'STRIPE_SECRET_KEY',
    ]);
    expect(paths({ ...stagingEnv('general'), AUTOPILOT_ENV: 'prod' })).toEqual(['AUTOPILOT_ENV']);
    expect(paths({ ...stagingEnv('general'), WEB_ORIGIN: 'http://staging.example' })).toEqual([
      'WEB_ORIGIN',
    ]);
  });

  it('never prints a value, even a malformed one', () => {
    const marker = 'value-marker-5d1e';
    const env = {
      ...stagingEnv('general'),
      DATABASE_URL: `postgres://u:${marker}@`,
      ANTHROPIC_API_KEY: marker,
      CONTACT_KEYS: marker,
      GMAIL_PUSH_TOPIC: marker,
    };
    let text = '';
    try {
      loadWorkerConfig(env);
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err;
      text = `${err.message}\n${formatConfigError('autopilot-workers', err)}`;
    }
    expect(text).toContain('CONTACT_KEYS is malformed');
    expect(text).not.toContain(marker);
  });

  it('the resume import is general-only, needs the buckets, and a real import key outside dev', () => {
    const fn = { RESUME_EXTRACT_FUNCTION: 'autopilot-staging-resume-extract' };
    const general = stagingEnv('general');
    delete general['KMS_IMPORT_KEY_ID'];
    expect(paths(general)).toEqual(['KMS_IMPORT_KEY_ID']);
    expect(paths({ ...devEnv('general'), ...fn, AWS_REGION: 'us-east-1' })).toEqual([
      'RESUME_EXTRACT_FUNCTION',
    ]);
    expect(
      paths({ ...stagingEnv('privacy'), ...fn, KMS_IMPORT_KEY_ID: 'alias/autopilot/x/import' }),
    ).toEqual(['KMS_IMPORT_KEY_ID', 'RESUME_EXTRACT_FUNCTION']);
  });

  it('empty strings count as unset', () => {
    expect(paths({ ...stagingEnv('general'), CONTACT_KEYS: '' })).toContain('CONTACT_KEYS');
  });
});

describe('T-728 system-test settings', () => {
  it('takes the fixture network in dev and refuses it in a deployed process', () => {
    const env = { ...devEnv('general'), FIXTURE_NETWORK_ORIGIN: 'http://[::1]:4100' };
    expect(loadWorkerConfig(env).FIXTURE_NETWORK_ORIGIN).toBe('http://[::1]:4100');
    expect(paths({ ...env, AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE' })).toEqual([
      'FIXTURE_NETWORK_ORIGIN',
    ]);
    expect(paths({ ...stagingEnv('general'), RESUME_EXTRACT_LOCAL: '1' })).toContain(
      'RESUME_EXTRACT_LOCAL',
    );
  });
});

describe('T-728 dev object directory and local extraction', () => {
  const origin = 'http://127.0.0.1:4100';
  it('needs the fixture network for the directory, and the directory for local extraction', () => {
    const env = devEnv('general');
    expect(paths({ ...env, DEV_OBJECT_DIR: '/tmp/objs' })).toEqual(['FIXTURE_NETWORK_ORIGIN']);
    expect(paths({ ...env, RESUME_EXTRACT_LOCAL: '1' })).toEqual(['DEV_OBJECT_DIR']);
    expect(
      paths({ ...env, DEV_OBJECT_DIR: 'relative/dir', FIXTURE_NETWORK_ORIGIN: origin }),
    ).toEqual(['DEV_OBJECT_DIR']);
    const cfg = loadWorkerConfig({
      ...env,
      DEV_OBJECT_DIR: '/tmp/objs',
      FIXTURE_NETWORK_ORIGIN: origin,
      RESUME_EXTRACT_LOCAL: '1',
    });
    expect(cfg.RESUME_EXTRACT_LOCAL).toBe('1');
  });

  it('the privacy role takes the directory in dev and is refused it in a deployed process (T-810)', () => {
    const dir = { DEV_OBJECT_DIR: '/tmp/objs', FIXTURE_NETWORK_ORIGIN: origin };
    expect(loadWorkerConfig({ ...devEnv('privacy'), ...dir }).DEV_OBJECT_DIR).toBe('/tmp/objs');
    expect(paths({ ...stagingEnv('privacy'), ...dir })).toContain('FIXTURE_NETWORK_ORIGIN');
    expect(paths({ ...stagingEnv('privacy'), DEV_OBJECT_DIR: '/tmp/objs' })).toContain(
      'FIXTURE_NETWORK_ORIGIN',
    );
    expect(paths({ ...devEnv('privacy'), ...dir, AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE' })).toContain(
      'FIXTURE_NETWORK_ORIGIN',
    );
    const prod = {
      ...stagingEnv('privacy'),
      ENV: 'prod',
      AUTOPILOT_ENV: 'prod',
      STRIPE_SECRET_KEY: fakeStripeKey('live'),
    };
    expect(issuesOf(prod)).toEqual([]);
    expect(paths({ ...prod, ...dir })).toContain('FIXTURE_NETWORK_ORIGIN');
  });
});

describe('T-728 scripted model answers (LLM_MODE=scripted)', () => {
  const origin = 'http://127.0.0.1:4100';
  it('is taken in dev with a loopback fixture network, and refused everywhere else', () => {
    const env = { ...devEnv('general'), LLM_MODE: 'scripted', FIXTURE_NETWORK_ORIGIN: origin };
    expect(loadWorkerConfig(env).LLM_MODE).toBe('scripted');
    expect(paths({ ...env, FIXTURE_NETWORK_ORIGIN: undefined })).toEqual(['LLM_MODE']);
    expect(paths({ ...env, NODE_ENV: 'production' })).toContain('LLM_MODE');
    expect(
      paths({ ...stagingEnv('general'), LLM_MODE: 'scripted', FIXTURE_NETWORK_ORIGIN: origin }),
    ).toContain('LLM_MODE');
  });
});
