import { describe, expect, it } from 'vitest';
import { cleanTitle, titleForCatalog } from './title.js';

const CLEAN: ReadonlyArray<readonly [string, string]> = [
  ['Software Engineer', 'Software Engineer'],
  ['Software Engineer (Remote)', 'Software Engineer'],
  ['Software Engineer - Remote', 'Software Engineer'],
  ['Software Engineer | Hybrid', 'Software Engineer'],
  ['Software Engineer [Remote - US]', 'Software Engineer'],
  ['Senior Software Engineer (R-12345)', 'Senior Software Engineer'],
  ['Senior Software Engineer #4821', 'Senior Software Engineer'],
  ['Data Scientist (Req 99812)', 'Data Scientist'],
  ['Data Scientist - JR10234', 'Data Scientist'],
  ['Product Manager - NYC', 'Product Manager'],
  ['Product Manager, New York, NY', 'Product Manager'],
  ['Product Manager (San Francisco, CA)', 'Product Manager'],
  ['Backend Engineer, Payments', 'Backend Engineer'],
  ['Backend Engineer - Payments Platform', 'Backend Engineer'],
  ['Software Engineer II, Search', 'Software Engineer II'],
  ['Machine Learning Engineer (Python)', 'Machine Learning Engineer (Python)'],
  ['Software Engineer (Backend)', 'Software Engineer (Backend)'],
  ['Director, Engineering', 'Director, Engineering'],
  ['Manager, Product', 'Manager, Product'],
  ['Head of Design', 'Head of Design'],
  ['Account Executive (Full-time)', 'Account Executive'],
  ['Account Executive – Contract', 'Account Executive'],
  ['🚀 Frontend Developer 🚀', 'Frontend Developer'],
  ['Frontend   Developer!!!', 'Frontend Developer!'],
  ['Ｓｏｆｔｗａｒｅ Ｅｎｇｉｎｅｅｒ', 'Software Engineer'],
  ['Site Reliability Engineer (SRE) - EMEA', 'Site Reliability Engineer (SRE)'],
  ['DevOps Engineer (m/f/d)', 'DevOps Engineer'],
  ['Staff Engineer ($180,000 - $220,000)', 'Staff Engineer'],
  ['UX Designer, Remote', 'UX Designer'],
  ['Security Engineer - Hybrid (Austin)', 'Security Engineer'],
  ['Data Engineer (Remote, US)', 'Data Engineer'],
  ['Platform Engineer | Seattle', 'Platform Engineer'],
  ['Customer Success Manager - Enterprise', 'Customer Success Manager'],
  ['  Sales Engineer  ', 'Sales Engineer'],
  ['Software Engineer, Backend (Remote)', 'Software Engineer'],
  ['Technical Writer - Part-time', 'Technical Writer'],
  ['Engineering Manager (REQ-20481)', 'Engineering Manager'],
  ['Android Developer - ID 5521', 'Android Developer'],
  ['iOS Engineer - Remote (US)', 'iOS Engineer'],
  ['Research Scientist, Applied ML', 'Research Scientist'],
  ['Senior Director, Engineering', 'Senior Director, Engineering'],
  ['VP, Marketing', 'VP, Marketing'],
  ['Recruiter (Contract) - Boston', 'Recruiter'],
  ['Data Analyst – Remote', 'Data Analyst'],
  ['Software Engineer (Intern) - Summer 2027', 'Software Engineer (Intern)'],
  ['Business Analyst / Remote', 'Business Analyst / Remote'],
  ['Full Stack Engineer (Remote) - US', 'Full Stack Engineer'],
  ['QA Engineer | Remote | EMEA', 'QA Engineer'],
  ['Cloud Architect - London', 'Cloud Architect'],
  ['Software Engineer (New Grad) [Remote]', 'Software Engineer (New Grad)'],
  ['Designer - Brand', 'Designer'],
];

describe('cleanTitle', () => {
  it.each(CLEAN)('%s', (raw, expected) => {
    expect(cleanTitle(raw)).toBe(expected);
  });

  it('is idempotent on its own output', () => {
    for (const [, out] of CLEAN) expect(cleanTitle(out)).toBe(cleanTitle(cleanTitle(out)));
  });
});

describe('titleForCatalog', () => {
  it.each([
    ['Senior Software Engineer', 'software engineer'],
    ['Staff Machine Learning Engineer', 'machine learning engineer'],
    ['Software Engineer II', 'software engineer'],
    ['Jr. Data Analyst', 'data analyst'],
    ['Lead Data Scientist', 'data scientist'],
    ['Principal Product Designer', 'product designer'],
    ['Associate Product Manager', 'product manager'],
    ['Software Engineer (Python)', 'software engineer python'],
  ])('%s', (cleaned, expected) => {
    expect(titleForCatalog(cleaned)).toBe(expected);
  });
});
