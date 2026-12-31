/**
 * T-956 (watchdog note on #748): SubmitGate names hiring systems by the terms register's enum, and
 * every domain the Auto lane may submit to belongs to the system the register lists it under.
 */
import {
  REGISTERED_HIRING_SYSTEMS,
  REGISTERED_TERMS_HOSTS,
  type RegisteredHiringSystem,
} from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { AUTO_SUBMIT_DOMAINS, hiringSystemOf } from './submit-gate.js';

describe('SubmitGate hiring systems agree with the terms register (T-956)', () => {
  it('every Auto domain maps to a registered system whose terms hosts include that domain', () => {
    expect(AUTO_SUBMIT_DOMAINS.length).toBeGreaterThan(0);
    for (const domain of AUTO_SUBMIT_DOMAINS) {
      const system = hiringSystemOf(`https://boards.${domain}/acme/jobs/1`);
      expect(REGISTERED_HIRING_SYSTEMS, domain).toContain(system);
      expect(REGISTERED_TERMS_HOSTS[system as RegisteredHiringSystem], domain).toContain(domain);
    }
  });

  it('a host outside the Auto domains has no system, whatever the register knows', () => {
    expect(hiringSystemOf('https://jobs.workable.com/acme/1')).toBeNull();
    expect(hiringSystemOf('https://greenhouse.io.example.com/x')).toBeNull();
  });
});
