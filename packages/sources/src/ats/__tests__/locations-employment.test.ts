/**
 * T-830: every place of a posting and its employment type, read by the connectors.
 * Postings are built from the documented response shapes; nothing is fetched.
 */
import { describe, expect, it } from 'vitest';
import type { BoardRef, RawPosting } from '../../core/connector.js';
import { ashbyConnector } from '../ashby.js';
import { employmentTypeOf, joinLocations, payPeriodOf } from '../common.js';
import { leverConnector } from '../lever.js';
import { recruiteeConnector } from '../recruitee.js';
import { smartrecruitersConnector } from '../smartrecruiters.js';
import { workableConnector } from '../workable.js';

const board = (ats: string): BoardRef => ({
  id: '00000000-0000-4000-8000-000000000001',
  ats,
  slug: 'acme',
  url: null,
  etag: null,
});
const posting = (externalId: string, payload: unknown): RawPosting => ({
  externalId,
  url: 'https://example.com/x',
  payload,
});

describe('employmentTypeOf', () => {
  it.each([
    ['Full-time', 'full_time'],
    ['FullTime', 'full_time'],
    ['full_time', 'full_time'],
    ['Part Time', 'part_time'],
    ['PartTime', 'part_time'],
    ['Contract', 'contract'],
    ['Contractor', 'contract'],
    ['Intern', 'internship'],
    ['Internship', 'internship'],
    ['Temporary', 'temporary'],
    ['Seasonal', 'temporary'],
  ])('reads %s as %s', (label, want) => {
    expect(employmentTypeOf(label)).toBe(want);
  });
  it('reads nothing into an empty or unknown label', () => {
    expect(employmentTypeOf('')).toBeUndefined();
    expect(employmentTypeOf(null)).toBeUndefined();
    expect(employmentTypeOf('Other')).toBeUndefined();
  });
});

describe('joinLocations', () => {
  it('keeps the first place first, drops repeats and blanks, and joins with a semicolon', () => {
    expect(
      joinLocations(['Austin, TX', null, 'New York, NY', 'austin, tx', ' ', 'Remote (US)']),
    ).toBe('Austin, TX; New York, NY; Remote (US)');
  });
  it('returns nothing for no places, keeps at most 20, and stays within the field', () => {
    expect(joinLocations([])).toBeUndefined();
    expect(joinLocations([null, ''])).toBeUndefined();
    const many = Array.from({ length: 30 }, (_, i) => `City ${i}`);
    expect(joinLocations(many)?.split('; ')).toHaveLength(20);
    const long = Array.from({ length: 20 }, (_, i) => `${'x'.repeat(290)}${i}`);
    expect(joinLocations(long)?.length).toBeLessThanOrEqual(2_000);
  });
  it('never lets a place name carry the separator', () => {
    expect(joinLocations(['Paris; France'])).toBe('Paris, France');
  });
});

describe('Lever', () => {
  const base = {
    id: '11111111-2222-4333-8444-555555555555',
    text: 'Support Engineer',
    hostedUrl: 'https://jobs.lever.co/acme/11111111-2222-4333-8444-555555555555',
  };
  it('keeps every location, the main one first (T-830 AC 1)', () => {
    const job = leverConnector.normalize(
      posting(base.id, {
        ...base,
        categories: {
          location: 'Austin, TX',
          allLocations: ['Austin, TX', 'New York, NY', 'Denver, CO'],
          commitment: 'Full-time',
        },
      }),
      board('lever'),
    );
    expect(job.location).toBe('Austin, TX; New York, NY; Denver, CO');
    expect(job.employmentType).toBe('full_time');
  });
  it('states no type when the commitment is missing or not one of the five', () => {
    const none = leverConnector.normalize(posting(base.id, base), board('lever'));
    expect(none.employmentType).toBeUndefined();
    expect(none.location).toBeUndefined();
    const odd = leverConnector.normalize(
      posting(base.id, { ...base, categories: { commitment: 'Other' } }),
      board('lever'),
    );
    expect(odd.employmentType).toBeUndefined();
  });
});

describe('Ashby', () => {
  const base = { id: 'a1', title: 'Designer', jobUrl: 'https://jobs.ashbyhq.com/acme/a1' };
  it('keeps the secondary locations and the employment type (T-830 AC 1, 3)', () => {
    const job = ashbyConnector.normalize(
      posting('a1', {
        ...base,
        location: 'San Francisco, CA',
        secondaryLocations: [{ location: 'Remote (US)' }, { location: 'Toronto, ON' }, {}],
        employmentType: 'Contract',
      }),
      board('ashby'),
    );
    expect(job.location).toBe('San Francisco, CA; Remote (US); Toronto, ON');
    expect(job.employmentType).toBe('contract');
  });
  it('reads Intern as an internship', () => {
    const job = ashbyConnector.normalize(
      posting('a1', { ...base, employmentType: 'Intern' }),
      board('ashby'),
    );
    expect(job.employmentType).toBe('internship');
  });
});

describe('the other connectors', () => {
  it('Workable reads employment_type', () => {
    const job = workableConnector.normalize(
      posting('W1', {
        shortcode: 'W1',
        title: 'Cook',
        url: 'https://apply.workable.com/acme/j/W1/',
        employment_type: 'Part-time',
      }),
      board('workable'),
    );
    expect(job.employmentType).toBe('part_time');
  });
  it('Recruitee reads employment_type_code', () => {
    const job = recruiteeConnector.normalize(
      posting('7', {
        id: 7,
        title: 'Analyst',
        careers_url: 'https://acme.recruitee.com/o/analyst',
        employment_type_code: 'internship',
      }),
      board('recruitee'),
    );
    expect(job.employmentType).toBe('internship');
  });
  it('SmartRecruiters reads typeOfEmployment', () => {
    const job = smartrecruitersConnector.normalize(
      posting('s1', {
        company: 'acme',
        item: { id: 's1', name: 'Driver', typeOfEmployment: { label: 'Temporary' } },
      }),
      board('smartrecruiters'),
    );
    expect(job.employmentType).toBe('temporary');
  });
});

describe('payPeriodOf', () => {
  it.each([
    ['1 YEAR', 'year'],
    ['per-hour-wage', 'hour'],
    ['monthly', 'month'],
    ['semi-monthly', undefined],
    ['bi-weekly', undefined],
    ['twice a month', undefined],
    ['week', undefined],
  ])('reads %s as %s', (label, want) => {
    expect(payPeriodOf(label)).toBe(want);
  });
});
