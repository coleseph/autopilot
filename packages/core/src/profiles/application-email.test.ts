import { describe, expect, it } from 'vitest';
import { applicationEmail } from './application-email.js';
import { jobsAddress } from './contact-email.js';

const at = (over: Partial<Parameters<typeof applicationEmail>[0]> = {}) =>
  applicationEmail({
    ats: 'greenhouse',
    choice: 'application',
    hasApplicationAddress: true,
    refusedHere: { application: false, forwarding: false },
    ...over,
  });

describe('which address a form gets (T-1014, T-1013 section 4.2)', () => {
  it.each(['workday', 'taleo', 'icims'])(
    'T-1014 AC 5: a form of %s makes an account, so it gets the plain address whatever is chosen',
    (ats) => {
      for (const choice of ['application', 'forwarding', null] as const)
        expect(at({ ats, choice })).toBe('plain');
    },
  );

  it('T-1014 AC 5: our address when it is chosen and accepts mail, or the plain one', () => {
    expect(at()).toBe('application');
    expect(at({ hasApplicationAddress: false })).toBe('plain');
  });

  it('T-1014 AC 5: the tagged address for a mail rule, also when an old address of ours is left', () => {
    expect(at({ choice: 'forwarding' })).toBe('jobs');
    expect(at({ choice: 'forwarding', hasApplicationAddress: false })).toBe('jobs');
  });

  it('T-1014 AC 5: the plain address where the form refused that kind before, and only that kind', () => {
    const domain = { application: true, forwarding: false };
    expect(at({ refusedHere: domain })).toBe('plain');
    expect(at({ choice: 'forwarding', refusedHere: domain })).toBe('jobs');
    const tag = { application: false, forwarding: true };
    expect(at({ refusedHere: tag })).toBe('application');
    expect(at({ choice: 'forwarding', refusedHere: tag })).toBe('plain');
  });

  it('T-1014: the plain address until something is chosen', () => {
    expect(at({ choice: null })).toBe('plain');
  });

  it('puts the tag of ADR-0005 on the account address, in place of one it has', () => {
    expect(jobsAddress('jane@example.com')).toBe('jane+jobs@example.com');
    expect(jobsAddress('jane+news@example.com')).toBe('jane+jobs@example.com');
  });
});
