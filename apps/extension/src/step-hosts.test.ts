/** T-754 D12, D13, AC 5 and AC 6: which pages a step is filled on, and which permission is asked. */
import { PERSON_SENDS_SYSTEMS } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  STEP_HOST_RULES,
  STEP_SYSTEMS_BUILT,
  optionalStepOrigins,
  stepPlaceOf,
  stepScriptsFor,
} from './step-hosts.js';

const ALL = [...PERSON_SENDS_SYSTEMS];

describe('T-754 AC 5: the outer ring of hosts', () => {
  it.each([
    ['https://jobs.smartrecruiters.com/Acme/7431', 'smartrecruiters'],
    ['https://apply.workable.com/acme/j/ABC123/apply', 'workable'],
    ['https://recruiting.paylocity.com/Recruiting/Jobs/Details/1', 'paylocity'],
    ['https://acme.wd5.myworkdayjobs.com/en-US/careers/job/x', 'workday'],
    ['https://acme.taleo.net/careersection/2/jobapply.ftl', 'taleo'],
    ['https://abcd.fa.us2.oraclecloud.com/hcmUI/CandidateExperience', 'oracle_recruiting'],
    ['https://careers-acme.icims.com/jobs/1/job', 'icims'],
  ])('%s is %s', (url, system) => {
    expect(stepPlaceOf(url, 'prod', ALL)?.system).toBe(system);
  });

  it.each([
    'https://jobs.workable.com/view/abc',
    'https://smartrecruiters.com/Acme/1',
    'https://jobs.smartrecruiters.com.evil.test/Acme/1',
    'https://evil-smartrecruiters.com/Acme/1',
    'https://myworkdayjobs.com/x',
    'https://jobs.smartrecruiters.com:8443/Acme/1',
    'http://jobs.smartrecruiters.com/Acme/1',
    'https://user:pw@jobs.smartrecruiters.com/Acme/1',
    'https://careers.acme.com/apply',
    'https://www.linkedin.com/jobs/view/1',
    'not a url',
  ])('%s is not a page we fill', (url) => {
    expect(stepPlaceOf(url, 'prod', ALL)).toBeNull();
  });

  it('a system without a built spec is named, with no script', () => {
    expect(stepPlaceOf('https://apply.workable.com/acme/j/A/apply', 'prod', [])).toEqual({
      system: 'workable',
      script: null,
      origins: ['https://apply.workable.com/*'],
    });
  });

  it('the loopback fixture exists outside production only', () => {
    const url = 'http://127.0.0.1:5123/step-fixture/FixtureCo/123';
    expect(stepPlaceOf(url, 'test')).toEqual({
      system: 'smartrecruiters',
      script: 'fixture',
      origins: ['http://127.0.0.1/*'],
    });
    expect(stepPlaceOf(url, 'prod')).toBeNull();
    expect(stepPlaceOf('http://127.0.0.1:5123/greenhouse/x', 'test')).toBeNull();
  });
});

describe('T-754 D13: the permission asked for', () => {
  it('Oracle Recruiting, Taleo and iCIMS are asked for the exact host, never a wildcard', () => {
    for (const url of [
      'https://acme.taleo.net/careersection/2/jobapply.ftl',
      'https://abcd.fa.us2.oraclecloud.com/hcmUI/CandidateExperience',
      'https://careers-acme.icims.com/jobs/1/job',
    ]) {
      const place = stepPlaceOf(url, 'prod', ALL);
      expect(place?.origins).toEqual([`https://${new URL(url).hostname}/*`]);
      expect(place?.origins.join()).not.toContain('*.');
    }
    for (const s of ['taleo', 'oracle_recruiting', 'icims'] as const)
      expect(STEP_HOST_RULES[s].exactHost).toBe(true);
  });

  it('the others are asked per system', () => {
    expect(stepPlaceOf('https://acme.wd1.myworkdayjobs.com/x', 'prod', ALL)?.origins).toEqual([
      'https://*.myworkdayjobs.com/*',
    ]);
  });

  it('the manifest lists the wide pattern for every built system, exact-host ones too', () => {
    expect(optionalStepOrigins(ALL)).toEqual([
      'https://jobs.smartrecruiters.com/*',
      'https://apply.workable.com/*',
      'https://recruiting.paylocity.com/*',
      'https://*.myworkdayjobs.com/*',
      'https://*.taleo.net/*',
      'https://*.oraclecloud.com/*',
      'https://*.icims.com/*',
    ]);
    expect(optionalStepOrigins([])).toEqual([]);
  });

  it('until part 5 no system is built, so production ships no step script', () => {
    expect(STEP_SYSTEMS_BUILT).toEqual([]);
    expect(stepScriptsFor('prod')).toEqual([]);
    expect(stepScriptsFor('test')).toEqual(['fixture']);
  });
});
