/** T-968 part 4c: the employer worker starts only with its own logins, keys and settings. */
import { ConfigError } from '@autopilot/config';
import { describe, expect, it } from 'vitest';
import { loadEmployerWorkerConfig } from './config.js';

const db = (login: string) => `postgres://${login}@db.internal:5432/autopilot`;
const dev = {
  ENV: 'dev',
  LISTING_DATABASE_URL: db('autopilot_listing_login'),
  VERIFIER_DATABASE_URL: db('autopilot_verifier_login'),
};
const staging = {
  ...dev,
  ENV: 'staging',
  AUTOPILOT_ENV: 'staging',
  DB_IAM_AUTH: '1',
  AWS_REGION: 'us-east-1',
  EMPLOYER_LISTING: '1',
  LLM_MODE: 'live',
  LLM_ALLOW_LIVE: '1',
  VOYAGE_API_KEY: 'v'.repeat(24),
  WEB_ORIGIN: 'https://app.example.com',
};
function refused(env: Record<string, string | undefined>): string {
  try {
    loadEmployerWorkerConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.message;
    throw err;
  }
  return '';
}

describe('the employer worker config', () => {
  it('starts in dev with the two logins alone, and in staging with everything', () => {
    expect(refused(dev)).toBe('');
    expect(refused(staging)).toBe('');
  });

  it.each([
    ['LISTING_DATABASE_URL', db('autopilot_worker_login')],
    ['LISTING_DATABASE_URL', db('autopilot_verifier_login')],
    ['VERIFIER_DATABASE_URL', db('autopilot_listing_login')],
  ])('refuses another login in %s', (name, value) => {
    const message = refused({ ...dev, [name]: value });
    expect(message).toContain(name);
    expect(message).not.toContain('db.internal');
  });

  it.each(['DATABASE_URL', 'DBOS_DATABASE_URL', 'ANTHROPIC_API_KEY'])(
    'refuses %s, which belongs to another process',
    (name) => {
      expect(refused({ ...dev, [name]: 'postgres://x@y/z-long-enough' })).toContain(name);
    },
  );

  it.each([
    'DB_IAM_AUTH',
    'AWS_REGION',
    'LLM_MODE',
    'LLM_ALLOW_LIVE',
    'VOYAGE_API_KEY',
    'WEB_ORIGIN',
  ])('refuses staging without %s', (name) => {
    expect(refused({ ...staging, [name]: undefined })).toContain(name);
  });

  it('refuses a deployed check of claims against a plain http address', () => {
    expect(refused({ ...staging, WEB_ORIGIN: 'http://app.example.com' })).toContain('WEB_ORIGIN');
  });

  it('needs no embedding key while listing is off', () => {
    const off = { EMPLOYER_LISTING: undefined, LLM_MODE: undefined, LLM_ALLOW_LIVE: undefined };
    expect(refused({ ...staging, ...off, VOYAGE_API_KEY: undefined })).toBe('');
  });

  it('never checks a deployed job with made-up vectors', () => {
    expect(refused({ ...staging, LLM_MODE: 'replay' })).toContain('LLM_MODE');
  });
});
