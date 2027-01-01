import type { Preferences } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  excludedText,
  formatLocations,
  inputFromForm,
  lines,
  parseLocations,
  triValue,
} from './preferences-view.js';
import { intentLabel } from './profiles-view.js';

const form = (entries: [string, string][]) => {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
};

describe('preferences form (T-721)', () => {
  it('lines trims, drops blanks and repeats', () => {
    expect(lines(' a \r\n\nb\nA\n')).toEqual(['a', 'b']);
  });

  it('locations take an optional radius after a bar', () => {
    expect(parseLocations('Austin, TX | 25\nRemote\nDenver | far')).toEqual([
      { text: 'Austin, TX', radiusMiles: 25 },
      { text: 'Remote' },
      { text: 'Denver' },
    ]);
  });

  it('builds the whole body: blanks are not set, checkboxes become lists', () => {
    const r = inputFromForm(
      form([
        ['compFloor', '$150,000'],
        ['compTarget', ''],
        ['compCurrency', 'usd'],
        ['compBasis', 'total'],
        ['workModes', 'remote'],
        ['workModes', 'bogus'],
        ['workTypes', 'contract'],
        ['companySizes', '51-200'],
        ['relocationOk', 'no'],
        ['visaSponsorshipNeeded', ''],
        ['startDate', ''],
        ['industries', 'Fintech\nHealth'],
        ['excludedCompanyNames', 'Acme'],
      ]),
    );
    expect(r).toEqual({
      ok: true,
      body: {
        compFloor: 150000,
        compTarget: null,
        compCurrency: 'USD',
        compBasis: 'total',
        locations: [],
        workModes: ['remote'],
        workTypes: ['contract'],
        relocationOk: false,
        companySizes: ['51-200'],
        industries: ['Fintech', 'Health'],
        excludedCompanyNames: ['Acme'],
        visaSponsorshipNeeded: null,
        startDate: null,
      },
    });
  });

  it('refuses pay that is not a whole number before it is sent', () => {
    expect(inputFromForm(form([['compFloor', 'lots']]))).toEqual({ ok: false, field: 'compFloor' });
    expect(inputFromForm(form([['compTarget', '1.5']]))).toEqual({
      ok: false,
      field: 'compTarget',
    });
  });

  it('shows saved values back in the form', () => {
    const p = {
      locations: [
        { text: 'Austin, TX', radiusMiles: 25 },
        { text: 'Remote', radiusMiles: 0 },
      ],
      excludedCompanies: [{ id: 'x', name: 'Acme' }],
      unresolvedCompanyNames: ['Nowhere Inc'],
    } as unknown as Preferences;
    expect(formatLocations(p)).toBe('Austin, TX | 25\nRemote');
    expect(excludedText(p)).toBe('Acme\nNowhere Inc');
    expect([triValue(true), triValue(false), triValue(null)]).toEqual(['yes', 'no', '']);
    expect(intentLabel('salary_expectation')).toBe('Salary expectation');
  });
});
