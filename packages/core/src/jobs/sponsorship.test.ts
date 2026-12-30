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
    'Is visa sponsorship available? No.',
    'Do you offer visa sponsorship? Unfortunately, no.',
    'Visa sponsorship available?\nNo',
    'We are unable at this time to\noffer visa sponsorship.',
    'If visa sponsorship is available, we will say so.',
    'Ask us whether visa sponsorship is available.',
    'Few roles offer visa sponsorship.',
    'Our clients rarely offer visa sponsorship.',
    'Visa sponsorship is offered only to current employees.',
    'Visa sponsorship may be available.',
    'Limited visa sponsorship is offered.',
    'Visa sponsorship available: N/A',
    'Visa sponsorship available: N/A.',
    'We hardly ever offer visa sponsorship.',
    'We offer visa sponsorship by exception.',
    'Visa sponsorship is available by exception only.',
  ])('%s is never read as an offer', (text) => {
    expect(sponsorshipStatement(text, false)).not.toBe('stated_yes');
  });

  it('"no matter where you are" is not a refusal', () => {
    expect(
      sponsorshipStatement('We offer visa sponsorship, no matter where you are.', false),
    ).not.toBe('stated_no');
    expect(
      sponsorshipStatement('Work from anywhere, no matter where you are. We sponsor visas.', false),
    ).not.toBe('stated_no');
  });

  it('keeps an offer that stands on its own line or wraps mid sentence', () => {
    for (const text of [
      'About us\nVisa sponsorship available\n- Remote',
      'We offer visa\nsponsorship.',
    ])
      expect(sponsorshipStatement(text, false)).toBe('stated_yes');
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
