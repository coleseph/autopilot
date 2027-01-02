/**
 * T-754 AC 1: SubmitGate refuses every address of a hiring system where the person sends, in
 * production, on the Auto lane, with no bot check on the page. These are example addresses of the
 * vendors' hosts; nothing is opened.
 */
import { describe, expect, it } from 'vitest';
import { STEP_SYSTEMS, type StepSystem } from '../step/systems.js';
import { resolveDeployment } from './deployment.js';
import { AUTO_SUBMIT_DOMAINS, createSubmitGate, hiringSystemOf } from './submit-gate.js';

const TARGETS: Readonly<Record<StepSystem, readonly string[]>> = {
  smartrecruiters: [
    'https://jobs.smartrecruiters.com/ExampleCo/1',
    'https://careers.smartrecruiters.com/ExampleCo',
  ],
  workable: [
    'https://apply.workable.com/exampleco/j/ABC/apply',
    'https://jobs.workable.com/view/abc',
  ],
  paylocity: ['https://recruiting.paylocity.com/Recruiting/Jobs/Apply/1'],
  workday: ['https://exampleco.wd5.myworkdayjobs.com/en-US/careers/job/1/apply'],
  taleo: ['https://exampleco.taleo.net/careersection/2/jobapply.ftl'],
  oracle_recruiting: [
    'https://abcd.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1/apply',
  ],
  icims: ['https://careers-exampleco.icims.com/jobs/1/job'],
};

const PROD = resolveDeployment({ buildTarget: 'prod', env: { AUTOPILOT_ENV: 'prod' } });
const quiet = { info: () => undefined, warn: () => undefined };

describe('T-754 AC 1: SubmitGate never sends to a person-sends system', () => {
  it('has an example address for every system on the list', () => {
    expect(Object.keys(TARGETS).sort()).toEqual([...STEP_SYSTEMS].sort());
  });

  const rows = STEP_SYSTEMS.flatMap((s) => TARGETS[s].map((url) => [s, url] as const));

  it.each(rows)('%s: %s is not an automatic-send address', (_system, url) => {
    expect(hiringSystemOf(url)).toBeNull();
    const host = new URL(url).hostname;
    for (const domain of AUTO_SUBMIT_DOMAINS)
      expect(host === domain || host.endsWith(`.${domain}`)).toBe(false);
  });

  it.each(rows)('%s: the gate refuses %s in prod on the Auto lane', async (_system, url) => {
    const gate = createSubmitGate({
      approvalCheck: () => Promise.resolve({ covered: true }),
      deployment: PROD,
      laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'lp-1' }),
      autoKilled: () => Promise.resolve(false),
      passiveChecksOpen: () => Promise.resolve(true),
      logger: quiet,
    });
    const decision = await gate.check({
      applicationId: 'app-1',
      traceId: 'trace-1',
      targetUrl: url,
      challengePresent: false,
    });
    expect(decision).toEqual({ allowed: false, reason: 'person_sends_system', detail: _system });
  });

  it.each(rows)('%s: %s is refused by name outside production too', async (system, url) => {
    for (const env of ['dev', 'staging']) {
      const gate = createSubmitGate({
        approvalCheck: () => Promise.resolve({ covered: true }),
        deployment: resolveDeployment({ buildTarget: 'dev', env: { AUTOPILOT_ENV: env } }),
        laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'lp-1' }),
        autoKilled: () => Promise.resolve(false),
        logger: quiet,
      });
      const decision = await gate.check({
        applicationId: 'app-1',
        traceId: 'trace-1',
        targetUrl: url,
        challengePresent: false,
      });
      expect(decision).toMatchObject({
        allowed: false,
        reason: 'person_sends_system',
        detail: system,
      });
    }
  });

  it('a look-alike host is not taken for the vendor, and is still refused', async () => {
    const gate = createSubmitGate({
      approvalCheck: () => Promise.resolve({ covered: true }),
      deployment: PROD,
      laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'lp-1' }),
      autoKilled: () => Promise.resolve(false),
      logger: quiet,
    });
    const decision = await gate.check({
      applicationId: 'app-1',
      traceId: 'trace-1',
      targetUrl: 'https://notworkable.com/exampleco/j/ABC/apply',
      challengePresent: false,
    });
    expect(decision).toMatchObject({ allowed: false, reason: 'ats_not_allowlisted' });
  });
});
