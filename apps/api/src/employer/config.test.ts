/**
 * T-965 D3, D4, D6: the employer process refuses a configuration borrowed from the candidate one,
 * and in staging and prod runs only as deployed (part 5). Errors name variables, never values.
 */
import { ConfigError } from '@autopilot/config';
import { describe, expect, it } from 'vitest';
import { loadEmployerBootConfig } from './config';

const base = {
  ENV: 'dev',
  DATABASE_URL: 'postgres://autopilot_employer_login:pw@localhost:5432/autopilot',
  EMPLOYER_WEB_ORIGIN: 'http://localhost:3100',
  EMPLOYER_AUTH_PROVIDER: 'fake',
  EMPLOYER_AUTH_KEY: 'employer-key-'.padEnd(40, 'k'),
};
const issues = (env: Record<string, string>): string[] => {
  try {
    loadEmployerBootConfig(env);
    return [];
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    return err.issues.map((i) => `${i.path}: ${i.message}`);
  }
};

describe('T-965 employer boot config', () => {
  it('accepts the fake provider in dev with the employer login', () => {
    expect(issues(base)).toEqual([]);
  });

  const key = (n: string) => `1:${Buffer.alloc(32, n).toString('base64')}`;
  const deployed = {
    ...base,
    ENV: 'prod',
    HOST: '0.0.0.0',
    DB_IAM_AUTH: '1',
    AWS_REGION: 'us-east-1',
    EMPLOYER_WEB_ORIGIN: 'https://employers.autopilot.test',
    EMPLOYER_AUTH_PROVIDER: 'workos',
    EMPLOYER_WORKOS_API_KEY: 'sk_test_'.padEnd(24, 'a'),
    EMPLOYER_WORKOS_CLIENT_ID: 'client_'.padEnd(20, 'e'),
    EMPLOYER_WORKOS_COOKIE_PASSWORD: 'e'.repeat(40),
    KV_URL: 'rediss://cache.autopilot.test:6379',
    KV_KEY_SECRET: 's'.repeat(32),
    KV_USER: 'autopilot-prod-employer',
    KV_CACHE_NAME: 'autopilot-prod',
    EMPLOYER_CLIENT_ASSERTION_KEYS: key('e'),
  };

  it('part 5: accepts staging and prod only as deployed', () => {
    expect(issues(deployed)).toEqual([]);
    expect(issues({ ...deployed, ENV: 'staging' })).toEqual([]);
  });

  it('part 5: staging and prod refuse every local stand-in', () => {
    const got = issues({
      ...base,
      ENV: 'staging',
      KV_URL: 'redis://127.0.0.1:6379',
      EMPLOYER_WEB_ORIGIN: 'http://employers.autopilot.test',
    });
    expect(got).toEqual([
      'KV_URL: must be rediss:// (IAM over TLS) outside dev and test',
      'KV_KEY_SECRET: is required outside dev and test',
      'KV_USER: is required outside dev and test',
      'KV_CACHE_NAME: is required outside dev and test',
      'AWS_REGION: is required outside dev and test',
      'DB_IAM_AUTH: must be 1 outside dev and test',
      'EMPLOYER_AUTH_PROVIDER: must be workos outside dev and test',
      'EMPLOYER_CLIENT_ASSERTION_KEYS: is required outside dev and test',
      'EMPLOYER_WEB_ORIGIN: must be https outside dev and test',
    ]);
  });

  it('T-965 D3: refuses the candidate web assertion key', () => {
    const got = issues({ ...deployed, CLIENT_ASSERTION_KEYS: key('e') });
    expect(got).toEqual([
      'EMPLOYER_CLIENT_ASSERTION_KEYS: must share no key with CLIENT_ASSERTION_KEYS',
    ]);
  });

  it('T-965 D3: refuses any key shared with the candidate web, whatever its version label', () => {
    const shared = Buffer.alloc(32, 7).toString('base64');
    const own = Buffer.alloc(32, 9).toString('base64');
    const got = issues({
      ...deployed,
      EMPLOYER_CLIENT_ASSERTION_KEYS: `1:${own},2:${shared}`,
      CLIENT_ASSERTION_KEYS: `5:${shared}`,
    });
    expect(got).toEqual([
      'EMPLOYER_CLIENT_ASSERTION_KEYS: must share no key with CLIENT_ASSERTION_KEYS',
    ]);
  });

  it('T-965 D4: refuses a database login other than autopilot_employer_login', () => {
    const got = issues({
      ...base,
      DATABASE_URL: 'postgres://autopilot_api_login:pw@localhost:5432/autopilot',
    });
    expect(got).toEqual(['DATABASE_URL: must connect as autopilot_employer_login']);
  });

  it('T-965 D3: needs its own WorkOS client, cookie password and key', () => {
    const shared = 'client_'.padEnd(20, 'c');
    const password = 'p'.repeat(40);
    const got = issues({
      ...base,
      EMPLOYER_AUTH_PROVIDER: 'workos',
      EMPLOYER_WORKOS_API_KEY: 'sk_test_'.padEnd(24, 'a'),
      EMPLOYER_WORKOS_CLIENT_ID: shared,
      EMPLOYER_WORKOS_COOKIE_PASSWORD: password,
      WORKOS_CLIENT_ID: shared,
      WORKOS_COOKIE_PASSWORD: password,
      AUTH_CSRF_KEY: base.EMPLOYER_AUTH_KEY,
    });
    expect(got).toEqual([
      'EMPLOYER_WORKOS_CLIENT_ID: must be its own WorkOS client',
      'EMPLOYER_WORKOS_COOKIE_PASSWORD: must be its own value',
      'EMPLOYER_AUTH_KEY: must not equal AUTH_CSRF_KEY',
    ]);
    expect(got.join('\n')).not.toContain(password);
  });

  it('refuses a partial WorkOS group', () => {
    expect(issues({ ...base, EMPLOYER_AUTH_PROVIDER: 'workos' })).toEqual([
      'EMPLOYER_WORKOS_API_KEY: is required when EMPLOYER_AUTH_PROVIDER=workos',
      'EMPLOYER_WORKOS_CLIENT_ID: is required when EMPLOYER_AUTH_PROVIDER=workos',
      'EMPLOYER_WORKOS_COOKIE_PASSWORD: is required when EMPLOYER_AUTH_PROVIDER=workos',
    ]);
  });
});
