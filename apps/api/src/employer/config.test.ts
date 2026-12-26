/**
 * T-965 D3, D4, D6: the employer process refuses a configuration borrowed from the candidate one,
 * and refuses staging and prod until part 5 deploys it. Errors name variables, never values.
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

  it('refuses staging and prod until part 5', () => {
    for (const ENV of ['staging', 'prod'])
      expect(issues({ ...base, ENV }).some((i) => i.startsWith('ENV:'))).toBe(true);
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
