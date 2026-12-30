/** T-961 D4: what a posting says about sponsorship; each negated form, and a mixed match. */
import { describe, expect, it } from 'vitest';
import { sponsorshipStatement } from './sponsorship.js';

describe('T-961 sponsorshipStatement', () => {
  it.each([
    'We will not sponsor visas.',
    'We are unable to sponsor at this time.',
    'No visa sponsorship available.',
    'Sponsorship is not available for this role.',
    'Visa sponsorship is not offered.',
    'We cannot sponsor work visas.',
    "We can't offer sponsorship.",
    'We won’t sponsor.',
    'We are not able to provide visa sponsorship.',
    'Candidates must work without current or future sponsorship.',
    'We do not sponsor.',
    'We don’t sponsor visas.',
  ])('%s is a refusal', (text) => {
    expect(sponsorshipStatement(text, false)).toBe('stated_no');
  });

  it.each([
    'We will sponsor the right person.',
    'Visa sponsorship available.',
    'Visa sponsorship is offered for this role.',
    'We offer visa sponsorship.',
    'H1B sponsorship is available.',
  ])('%s is an offer', (text) => {
    expect(sponsorshipStatement(text, false)).toBe('stated_yes');
  });

  it.each([
    'We do not currently offer visa sponsorship.',
    'No H1B sponsorship available.',
    'No relocation or visa sponsorship available.',
    'Neither relocation nor visa sponsorship is available.',
    'Unfortunately we no longer offer visa sponsorship.',
    'We never offer visa sponsorship.',
    'At this time we do not provide or offer visa sponsorship.',
    'Visa sponsorship is available for some roles but not this one.',
    'We will sponsor your conference travel.',
    'We do sponsor local meetups.',
    'Executive sponsorship is provided.',
  ])('%s is never read as an offer', (text) => {
    expect(sponsorshipStatement(text, false)).not.toBe('stated_yes');
  });

  it('a refusal wins over an offer, a knockout wins over text, and silence is unknown', () => {
    expect(
      sponsorshipStatement('Visa sponsorship available for seniors. No visa sponsorship.', false),
    ).toBe('stated_no');
    expect(sponsorshipStatement('Visa sponsorship available.', true)).toBe('stated_no');
    expect(sponsorshipStatement('We build things.', false)).toBe('unknown');
    expect(sponsorshipStatement('Experience with event sponsorship.', false)).toBe('unknown');
  });
});
