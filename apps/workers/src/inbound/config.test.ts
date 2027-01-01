import { ConfigError } from '@autopilot/config';
import { describe, expect, it } from 'vitest';
import { loadMailConfig } from './config.js';

const PROD = {
  ENV: 'prod',
  AUTOPILOT_ENV: 'prod',
  DATABASE_URL: 'postgres://autopilot_mail_login@db.example:5432/autopilot',
  DB_IAM_AUTH: '1',
  AWS_REGION: 'us-east-1',
  JOB_MAIL_DOMAIN: 'replies.example',
  JOB_MAIL_BUCKET: 'job-mail',
  JOB_MAIL_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/1/q',
  JOB_MAIL_ADDRESS_KEY: 'planted'.repeat(8),
  JOB_MAIL_MESSAGE_KEY: 'message'.repeat(8),
  LLM_MODE: 'live',
  LLM_ALLOW_LIVE: '1',
  LLM_DAILY_CEILING_USD: '25',
  ANTHROPIC_API_KEY: 'planted'.repeat(5),
};
const issues = (over: Record<string, string | undefined>): string => {
  try {
    loadMailConfig({ ...PROD, ...over });
    return '';
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return JSON.stringify(e.issues);
  }
};

describe('the mail service’s settings', () => {
  it('boots with what the stack gives it', () => {
    expect(issues({})).toBe('');
  });

  it('T-1016: the text versions need the sender and the trip key together, or neither', () => {
    const key = 'trip'.repeat(12);
    expect(issues({ FWD_FROM: 'replies@fwd.replies.example', JOB_MAIL_TRIP_KEY: key })).toBe('');
    expect(issues({ FWD_FROM: 'replies@fwd.replies.example' })).toContain('FWD_FROM');
    expect(issues({ JOB_MAIL_TRIP_KEY: key })).toContain('FWD_FROM');
  });

  it.each([
    ['DATABASE_URL', { DATABASE_URL: 'postgres://autopilot_worker_login@db.example/autopilot' }],
    ['DB_IAM_AUTH', { DB_IAM_AUTH: undefined }],
    ['LLM_MODE', { LLM_MODE: 'replay' }],
    ['LLM_ALLOW_LIVE', { LLM_ALLOW_LIVE: undefined }],
    ['LLM_DAILY_CEILING_USD', { LLM_DAILY_CEILING_USD: undefined }],
    ['ANTHROPIC_API_KEY', { ANTHROPIC_API_KEY: undefined }],
    ['JOB_MAIL_ADDRESS_KEY', { JOB_MAIL_ADDRESS_KEY: 'planted' }],
    ['JOB_MAIL_MESSAGE_KEY', { JOB_MAIL_MESSAGE_KEY: 'message' }],
    ['JOB_MAIL_DOMAIN', { JOB_MAIL_DOMAIN: 'Replies' }],
  ])('refuses to start with a wrong %s, naming no value', (name, over) => {
    const said = issues(over);
    expect(said).toContain(name);
    expect(said).not.toContain('planted');
  });
});
