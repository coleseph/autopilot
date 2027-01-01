import { describe, expect, it } from 'vitest';
import { employmentTypeFromTitle, readEmploymentType } from './employment.js';

describe('employmentTypeFromTitle', () => {
  it.each([
    ['Software Engineering Intern, Summer 2027', 'internship'],
    ['Data Science Internship', 'internship'],
    ['Designer (Contract)', 'contract'],
    ['Backend Engineer - Contract', 'contract'],
    ['Copywriter (Freelance)', 'contract'],
    ['Temporary Warehouse Associate', 'temporary'],
    ['Seasonal Cashier', 'temporary'],
    ['Intern, Data', 'internship'],
    ['Software Engineer Intern', 'internship'],
    ['Intern, Software Engineering', 'internship'],
    ['Data Science Internship - Summer 2027', 'internship'],
    ['Product Manager - Contract', 'contract'],
    ['Software Engineer, Contract', 'contract'],
    ['Seasonal Retail Associate', 'temporary'],
    ['Data Analyst - Intern', 'internship'],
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
  it.each([
    'Contractor Sales Representative',
    'General Contractor Estimator',
    'Manager, Contractor Safety',
    'Freelance Platform Product Manager',
    'Temporary Staffing Recruiter',
    'Seasonal Demand Planner',
    'Internship Program Manager',
    'Intern Recruiter',
    'University Recruiter, Interns',
    'Contract Recruiter',
    'Head of Internships',
    'Director of Internships',
    'Lead for Early Careers and Interns',
    'Recruiter - Interns',
    'Manager - Internships',
    'Recruiting Coordinator - Internship',
    'Program Manager (Internships)',
    'Campus Recruiter (Interns)',
    'Government Contracts Manager',
    'Contract Specialist',
  ])('%s names the work, not the terms: no type', (title) => {
    expect(employmentTypeFromTitle(title)).toBeNull();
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
