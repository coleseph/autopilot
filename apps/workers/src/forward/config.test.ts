import { ConfigError } from '@autopilot/config';
import { describe, expect, it } from 'vitest';
import { loadForwardConfig } from './config.js';

const base = {
  ENV: 'dev',
  DATABASE_URL: 'postgres://u@localhost:5432/db',
  JOB_MAIL_DOMAIN: 'mail.example.test',
  JOB_MAIL_BUCKET: 'job-mail-bucket',
  FWD_FROM: 'replies@fwd.mail.example.test',
  FWD_CONFIGURATION_SET: 'fwd-set',
  FWD_EVENT_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/123/fwd-events',
  JOB_MAIL_TRIP_KEY: 'k'.repeat(43),
};

describe('loadForwardConfig', () => {
  it('reads a complete dev environment', () => {
    expect(loadForwardConfig(base).PRODUCT_NAME).toBe('Autopilot');
  });
  it('refuses a sender that is not below our mail domain, and a missing trip key', () => {
    expect(() => loadForwardConfig({ ...base, FWD_FROM: 'replies@other.test' })).toThrow(
      ConfigError,
    );
    const rest: Record<string, string> = { ...base };
    delete rest['JOB_MAIL_TRIP_KEY'];
    expect(() => loadForwardConfig(rest)).toThrow(ConfigError);
  });
  it('outside dev it needs the tenant, IAM auth, the region and its own login', () => {
    expect(() => loadForwardConfig({ ...base, ENV: 'staging', AUTOPILOT_ENV: 'staging' })).toThrow(
      ConfigError,
    );
  });
});
