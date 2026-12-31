import { describe, expect, it } from 'vitest';
import { startEligibilityFlags } from './start-flags.js';

describe('T-865 D3: start page eligibility flags', () => {
  it.each([
    ['Active Top Secret clearance required.', true],
    ['An active secret security clearance is a must.', true],
    ['Must have TS/SCI.', true],
    ['Must hold a secret clearance.', true],
    ['Requires a full-scope polygraph.', true],
    ['You must be able to obtain and maintain a security clearance.', false],
    ['Must be eligible for a Secret clearance.', false],
    ['Ability to obtain a public trust is required.', false],
    ['We build security tools for clearance sales.', false],
    ['Secret clearance required; you can work from Reston.', true],
    ['Ability to obtain a clearance is a plus. Must hold an active Secret clearance.', true],
    ['', false],
  ])('clearance: %s', (text, expected) => {
    expect(startEligibilityFlags(text).needsClearance).toBe(expected);
  });

  it.each([
    ['US citizenship is required.', true],
    ['This role is open to U.S. citizens only.', true],
    ['Must be a US person under ITAR.', true],
    ['Remote across the United States.', false],
    ['', false],
  ])('US person: %s', (text, expected) => {
    expect(startEligibilityFlags(text).needsUsPerson).toBe(expected);
  });
});
