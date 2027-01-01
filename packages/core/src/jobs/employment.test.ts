import { describe, expect, it } from 'vitest';
import { employmentTypeFromTitle, readEmploymentType } from './employment.js';

describe('employmentTypeFromTitle', () => {
  it.each([
    ['Software Engineering Intern, Summer 2027', 'internship'],
    ['Data Science Internship', 'internship'],
    ['Designer (Contract)', 'contract'],
    ['Backend Engineer - Contract', 'contract'],
    ['Freelance Copywriter', 'contract'],
    ['Support Agent, Temporary', 'temporary'],
    ['Barista (Part-Time)', 'part_time'],
    ['Accountant, Full Time', 'full_time'],
    ['Part-time intern', 'internship'],
  ])('%s is %s', (title, want) => {
    expect(employmentTypeFromTitle(title)).toBe(want);
  });
  it('leaves a title that states no type alone, and words that only look like one', () => {
    expect(employmentTypeFromTitle('Senior Software Engineer')).toBeNull();
    expect(employmentTypeFromTitle('Contract Manager')).toBeNull();
    expect(employmentTypeFromTitle('Internal Tools Engineer')).toBeNull();
    expect(employmentTypeFromTitle('International Sales Director')).toBeNull();
    expect(employmentTypeFromTitle('Temp Sensor Firmware Engineer')).toBeNull();
  });
});

describe('readEmploymentType', () => {
  it('prefers what the hiring system states', () => {
    expect(readEmploymentType('full_time', 'Designer (Contract)')).toEqual({
      type: 'full_time',
      source: 'ats',
    });
  });
  it('falls back to the title, and to nothing', () => {
    expect(readEmploymentType(null, 'Designer (Contract)')).toEqual({
      type: 'contract',
      source: 'title',
    });
    expect(readEmploymentType(undefined, 'Designer')).toBeNull();
  });
});
