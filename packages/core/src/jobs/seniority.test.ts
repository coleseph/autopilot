import { describe, expect, it } from 'vitest';
import { fromModelSeniority, inferSeniority, type SeniorityKey } from './seniority.js';

const CASES: ReadonlyArray<readonly [string, SeniorityKey | null]> = [
  ['Software Engineer', null],
  ['Software Engineer I', 'junior'],
  ['Software Engineer II', 'mid'],
  ['Software Engineer III', 'senior'],
  ['Software Engineer IV', 'staff'],
  ['Software Engineer 2', 'mid'],
  ['Junior Developer', 'junior'],
  ['Jr. Data Analyst', 'junior'],
  ['Associate Software Engineer', 'junior'],
  ['New Grad Software Engineer', 'junior'],
  ['Entry Level Analyst', 'junior'],
  ['Graduate Engineer', 'junior'],
  ['Software Engineering Intern', 'intern'],
  ['Summer Internship - Data', 'intern'],
  ['Co-op Software Developer', 'intern'],
  ['Mid-level Backend Engineer', 'mid'],
  ['Senior Software Engineer', 'senior'],
  ['Sr. Software Engineer', 'senior'],
  ['Sr Data Scientist', 'senior'],
  ['Lead Data Scientist', 'senior'],
  ['Tech Lead', 'senior'],
  ['Team Lead, Support', 'senior'],
  ['Staff Software Engineer', 'staff'],
  ['Staff Data Scientist', 'staff'],
  ['Principal Engineer', 'principal'],
  ['Principal Product Manager', 'principal'],
  ['Distinguished Engineer', 'distinguished'],
  ['Engineering Fellow', 'distinguished'],
  ['Engineering Manager', 'manager'],
  ['Engineering Manager II', 'manager'],
  ['Manager, Data Science', 'manager'],
  ['Data Science Manager', 'manager'],
  ['Senior Engineering Manager', 'senior_manager'],
  ['Senior Manager, Security', 'senior_manager'],
  ['Product Manager', null],
  ['Senior Product Manager', 'senior'],
  ['Associate Product Manager', 'junior'],
  ['Group Product Manager', null],
  ['Program Manager', null],
  ['Technical Program Manager', null],
  ['Senior Technical Program Manager', 'senior'],
  ['Project Manager', null],
  ['Account Manager', null],
  ['Customer Success Manager', null],
  ['Director of Engineering', 'director'],
  ['Director, Product', 'director'],
  ['Head of Design', 'director'],
  ['Senior Director, Engineering', 'senior_director'],
  ['Vice President of Sales', 'vp'],
  ['VP, Marketing', 'vp'],
  ['SVP Engineering', 'vp'],
  ['Chief Technology Officer', 'c_level'],
  ['CTO', 'c_level'],
  ['Chief of Staff', 'c_level'],
  ['Staff Accountant', null],
  ['Staff Nurse', null],
  ['Lead Generation Specialist', 'senior'],
  ['Level 3 Support Engineer', 'senior'],
  ['Data Analyst', null],
  ['Principal Software Engineer, Search', 'principal'],
  ['Sales Development Representative', null],
  ['Engineering Lead', 'senior'],
  ['Software Developer Level 4', 'staff'],
  ['Early Career Software Engineer', 'junior'],
  ['Marketing Manager', null],
  ['Senior Marketing Manager', 'senior'],
  ['Operations Manager', null],
  ['Infrastructure Manager', 'manager'],
  ['Security Manager', 'manager'],
  ['Apprentice Developer', 'intern'],
  ['Executive Assistant', null],
];

describe('inferSeniority', () => {
  it.each(CASES)('%s', (title, expected) => {
    expect(inferSeniority(title)).toBe(expected);
  });
  it('covers every level key at least once', () => {
    const seen = new Set(CASES.map(([, k]) => k).filter((k) => k !== null));
    for (const k of [
      'intern',
      'junior',
      'mid',
      'senior',
      'staff',
      'principal',
      'distinguished',
      'manager',
      'senior_manager',
      'director',
      'senior_director',
      'vp',
      'c_level',
    ]) {
      expect(seen.has(k as SeniorityKey)).toBe(true);
    }
  });
});

describe('fromModelSeniority', () => {
  it('maps the model vocabulary onto level keys', () => {
    expect(fromModelSeniority('executive')).toBe('c_level');
    expect(fromModelSeniority('senior')).toBe('senior');
    expect(fromModelSeniority(null)).toBeNull();
    expect(fromModelSeniority('wizard')).toBeNull();
  });
});
