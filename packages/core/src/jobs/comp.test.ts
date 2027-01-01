import { describe, expect, it } from 'vitest';
import { annualize, normalizeComp, parseCompFromText } from './comp.js';

type Expect = readonly [number, number, string, string] | null; // min, max, currency, period

const TEXT: ReadonlyArray<readonly [string, Expect]> = [
  [
    'The pay range for this role is $120,000 - $150,000 per year.',
    [120_000, 150_000, 'USD', 'year'],
  ],
  ['Salary: $120k-$150k', [120_000, 150_000, 'USD', 'year']],
  ['Compensation: $120-150k annually', [120_000, 150_000, 'USD', 'year']],
  ['Base pay range: $95,000 to $125,000 USD', [95_000, 125_000, 'USD', 'year']],
  ['The salary range is 110,000 – 140,000 USD per year', [110_000, 140_000, 'USD', 'year']],
  ['Pay: $45 - $60 per hour', [93_600, 124_800, 'USD', 'hour']],
  ['Hourly rate: $50/hr - $70/hr', [104_000, 145_600, 'USD', 'hour']],
  ['Pay range $60-$80/hour', [124_800, 166_400, 'USD', 'hour']],
  ['Salary range is $8,000 - $10,000 per month', [96_000, 120_000, 'USD', 'month']],
  ['Compensation: £70,000 - £90,000 per year', [70_000, 90_000, 'GBP', 'year']],
  ['Salary: €65.000', null],
  ['Annual salary: CAD 100,000 - 130,000', [100_000, 130_000, 'CAD', 'year']],
  ['The expected base salary is $2.5m - $3m', null],
  [
    'Pay range: $130,000-$170,000 (California), $120,000-$160,000 (Texas)',
    [120_000, 170_000, 'USD', 'year'],
  ],
  [
    'Pay transparency: CA $150,000 - $190,000; NY $155,000 - $195,000; WA $145,000 - $185,000',
    [145_000, 195_000, 'USD', 'year'],
  ],
  ['We offer a 401(k) match up to 6% and a $5,000 sign-on bonus', null],
  ['Equity grant valued at $100,000 - $150,000 over four years', null],
  ['Relocation assistance of $10,000 - $20,000', null],
  ['5-7 years of experience required', null],
  ['3 - 5 years experience with Python', null],
  ['Compensation range: $90,000 - $400,000', null],
  ['Salary range: $5,000 - $6,000', null],
  ['Our offices are open 9 - 5', null],
  ['Compensation: between $140k and $180k', [140_000, 180_000, 'USD', 'year']],
  [
    'Annual base salary: $155,000 - $175,000 plus bonus and equity',
    [155_000, 175_000, 'USD', 'year'],
  ],
  ['Salary range: 85k - 105k', [85_000, 105_000, 'USD', 'year']],
  ['pay range: $200,000 to $260,000 a year', [200_000, 260_000, 'USD', 'year']],
  ['The hourly wage range is $32.50 - $41.25', [67_600, 85_800, 'USD', 'hour']],
  ['No pay information in this posting.', null],
  ['', null],
  ['Compensation: $25,000 - $30,000 per year', [25_000, 30_000, 'USD', 'year']],
  ['Salary: $9,000 - $12,000', null],
  ['Pay range of $110,000 - $130,000 AUD', [110_000, 130_000, 'AUD', 'year']],
  ['Total target compensation (OTE): $200,000 - $300,000', null],
  ['Expected salary $120,000–$140,000 depending on experience', [120_000, 140_000, 'USD', 'year']],
  ['Join 10 - 20 teammates in our Austin office', null],
  ['The range for this role is $150,000 - $200,000.', [150_000, 200_000, 'USD', 'year']],
];

describe('parseCompFromText', () => {
  it.each(TEXT)('%s', (text, expected) => {
    const got = parseCompFromText(text);
    if (expected === null) {
      expect(got).toBeNull();
    } else {
      expect(got).not.toBeNull();
      expect([got?.min, got?.max, got?.currency, got?.period]).toEqual([...expected]);
      expect(got?.source).toBe('text');
    }
  });
});

describe('the yearly conversion (T-830 AC 2)', () => {
  it('is 2,080 hours or 12 months a year, rounded to the unit', () => {
    expect(annualize(25, 'hour')).toBe(52_000);
    expect(annualize(22.5, 'hour')).toBe(46_800);
    expect(annualize(4_500, 'month')).toBe(54_000);
    expect(annualize(120_000, 'year')).toBe(120_000);
  });
  it('keeps the hourly and monthly figures of a text as written', () => {
    expect(parseCompFromText('Pay: $45 - $60 per hour')?.original).toEqual({ min: 45, max: 60 });
    expect(parseCompFromText('Salary range is $8,000 - $10,000 per month')?.original).toEqual({
      min: 8_000,
      max: 10_000,
    });
    expect(parseCompFromText('Salary: $120k-$150k')?.original).toBeNull();
  });
});

describe('normalizeComp', () => {
  it('prefers the connector figures', () => {
    expect(
      normalizeComp({ min: 100_000, max: 120_000, currency: 'USD' }, 'Pay range $1 - $2'),
    ).toEqual({
      min: 100_000,
      max: 120_000,
      currency: 'USD',
      period: 'year',
      source: 'ats',
      original: null,
    });
  });
  it('treats one figure as a point range', () => {
    expect(normalizeComp({ min: 90_000 }, null)?.max).toBe(90_000);
  });
  it('drops a connector range that is not a plausible salary and falls back to the text', () => {
    expect(normalizeComp({ min: 12, max: 400_000 }, null)).toBeNull();
    expect(normalizeComp({ min: 12, max: 400_000 }, 'Salary: $100,000 - $130,000')?.source).toBe(
      'text',
    );
  });
  it('T-830 AC 2: keeps the period and the figures as written for an hourly posting', () => {
    expect(
      normalizeComp(
        {
          min: annualize(25, 'hour'),
          max: annualize(32.5, 'hour'),
          currency: 'USD',
          period: 'hour',
          original: { min: 25, max: 32.5 },
        },
        null,
      ),
    ).toEqual({
      min: 52_000,
      max: 67_600,
      currency: 'USD',
      period: 'hour',
      source: 'ats',
      original: { min: 25, max: 32.5 },
    });
  });
  it('returns null with nothing to parse', () => {
    expect(normalizeComp(undefined, undefined)).toBeNull();
  });
});
