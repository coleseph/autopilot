/**
 * T-754 AC 1: no form adapter, the kind that can press Next and Submit, exists for a hiring system
 * where the person sends. The lane policies read "adapter ready" from this registry, so these
 * systems can never be placed for sending by us.
 */
import { PERSON_SENDS_SYSTEMS } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { ADAPTER_HOSTS, adapterForHost } from '../registry.js';

describe('T-754 AC 1: person-sends systems have no form adapter', () => {
  it('the registry of form adapters names none of them', () => {
    const withAdapter: readonly string[] = ADAPTER_HOSTS.map((a) => a.ats);
    for (const system of PERSON_SENDS_SYSTEMS) expect(withAdapter).not.toContain(system);
  });

  it('no form adapter serves one of their hosts', () => {
    const hosts = [
      'jobs.smartrecruiters.com',
      'apply.workable.com',
      'recruiting.paylocity.com',
      'exampleco.wd5.myworkdayjobs.com',
      'exampleco.taleo.net',
      'abcd.fa.us2.oraclecloud.com',
      'careers-exampleco.icims.com',
    ];
    for (const host of hosts) expect(adapterForHost(host)).toBeNull();
  });
});
