import { describe, expect, it } from 'vitest';
import { isDue, reminderDue } from './revalidation.ts';

describe('CASA revalidation reminder (T-513 AC 3)', () => {
  it('is not due without a Letter of Validation', () => {
    expect(reminderDue({ letterOfValidationOn: null })).toBeNull();
    expect(isDue({ letterOfValidationOn: null }, new Date('2099-01-01'))).toBe(false);
  });
  it('falls due 11 months after the letter', () => {
    const s = { letterOfValidationOn: '2027-03-15' };
    expect(reminderDue(s)?.toISOString().slice(0, 10)).toBe('2028-02-15');
    expect(isDue(s, new Date('2028-02-14T23:59:59Z'))).toBe(false);
    expect(isDue(s, new Date('2028-02-15T00:00:00Z'))).toBe(true);
  });
  it('clamps to the end of a shorter month', () => {
    expect(reminderDue({ letterOfValidationOn: '2027-03-31' })?.toISOString().slice(0, 10)).toBe(
      '2028-02-29',
    );
  });
  it('rejects a malformed date', () => {
    expect(() => reminderDue({ letterOfValidationOn: '15/03/2027' })).toThrow();
  });
});
