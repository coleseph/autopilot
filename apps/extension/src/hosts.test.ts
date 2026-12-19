import { describe, expect, it } from 'vitest';
import { adapterForUrl, isBlockedHost } from './hosts.js';

describe('extension hosts (AB-09)', () => {
  it.each([
    'linkedin.com',
    'www.linkedin.com',
    'uk.linkedin.com',
    'indeed.com',
    'www.indeed.co.uk',
    'glassdoor.com',
    'www.glassdoor.ca',
    'WWW.LINKEDIN.COM.',
  ])('%s is blocked', (h) => {
    expect(isBlockedHost(h)).toBe(true);
  });

  it.each(['boards.greenhouse.io', 'jobs.lever.co', 'example.com'])('%s is not blocked', (h) => {
    expect(isBlockedHost(h)).toBe(false);
  });

  it.each([
    ['https://boards.greenhouse.io/acme/jobs/1', 'prod', 'greenhouse'],
    ['https://job-boards.eu.greenhouse.io/acme/jobs/1', 'prod', 'greenhouse'],
    ['http://boards.greenhouse.io/acme/jobs/1', 'prod', null],
    ['https://user:pw@boards.greenhouse.io/acme/jobs/1', 'prod', null],
    ['https://www.linkedin.com/jobs/view/1', 'dev', null],
    ['http://127.0.0.1:4100/greenhouse/acme/jobs/1', 'prod', null],
    ['http://127.0.0.1:4100/greenhouse/acme/jobs/1', 'test', 'greenhouse'],
    ['http://localhost:4100/greenhouse/acme/jobs/1', 'dev', 'greenhouse'],
    ['http://127.0.0.1:4100/lever/acme/1', 'dev', 'lever'],
    ['http://127.0.0.1:4100/lever/acme/1', 'prod', null],
    ['https://jobs.lever.co/acme/0b6c0d9e-1f6a-4a52-9a77-6c3f0f0f0f0f', 'prod', 'lever'],
    ['https://jobs.ashbyhq.com/acme/0b6c0d9e-1f6a-4a52-9a77-6c3f0f0f0f0f', 'prod', 'ashby'],
    ['http://127.0.0.1:4100/ashby/acme/x', 'dev', 'ashby'],
    ['http://10.0.0.1/greenhouse/acme/jobs/1', 'dev', null],
    ['https://evil.example/greenhouse/acme/jobs/1', 'dev', null],
    ['nonsense', 'dev', null],
  ] as const)('adapterForUrl(%s, %s) = %s', (url, target, want) => {
    expect(adapterForUrl(url, target)).toBe(want);
  });
});
