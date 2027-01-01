/**
 * T-854 AC 3: 300 labelled postings for the early-career reader. Each posting is a title seed
 * crossed with a body; the label is what a person reading it would say. The set is written by hand
 * from the wording real postings use, it is not drawn from a crawl: a real labelled sample replaces
 * it when one exists (PR note). Negatives include the wording that looks like a kind and is not.
 */
import type { EarlyCareerKind } from './early-career.js';

export interface LabelledPosting {
  readonly title: string;
  readonly text: string;
  readonly label: EarlyCareerKind | null;
  /** The least years the text asks for, as a person reads it; null when it names none. */
  readonly years: number | null;
}

interface Seed {
  readonly title: string;
  readonly label: EarlyCareerKind | null;
}
interface Body {
  readonly text: string;
  readonly years: number | null;
}

const SEEDS: readonly Seed[] = [
  // internships
  { title: 'Software Engineering Intern', label: 'internship' },
  { title: 'Data Science Intern, Summer 2027', label: 'internship' },
  { title: 'Marketing Internship', label: 'internship' },
  { title: 'Product Design Intern (Summer 2027)', label: 'internship' },
  { title: 'Finance Intern - Fall', label: 'internship' },
  { title: 'Machine Learning Research Internship', label: 'internship' },
  { title: 'Sales Development Intern', label: 'internship' },
  { title: 'Intern, Security Engineering', label: 'internship' },
  { title: 'Business Analyst Intern', label: 'internship' },
  { title: 'Hardware Engineering Internship - Winter 2027', label: 'internship' },
  // co-ops
  { title: 'Software Engineer Co-op', label: 'co_op' },
  { title: 'Co-op, Data Engineering', label: 'co_op' },
  { title: 'Mechanical Engineering Co-op (6 months)', label: 'co_op' },
  { title: 'Product Management Co-op', label: 'co_op' },
  // graduate programmes
  { title: 'Graduate Software Engineer Program', label: 'graduate_program' },
  { title: 'New Grad Software Engineer', label: 'graduate_program' },
  { title: 'University Graduate, Data Analyst', label: 'graduate_program' },
  { title: 'Early Careers Program, Finance', label: 'graduate_program' },
  { title: 'Rotational Program - Operations', label: 'graduate_program' },
  { title: 'Graduate Scheme: Consulting', label: 'graduate_program' },
  { title: 'Recent Graduate Analyst', label: 'graduate_program' },
  { title: 'Campus Hire, Engineering', label: 'graduate_program' },
  { title: 'Graduate Developer Trainee', label: 'graduate_program' },
  // entry level
  { title: 'Junior Software Engineer', label: 'entry_level' },
  { title: 'Entry Level Data Analyst', label: 'entry_level' },
  { title: 'Entry-Level Customer Success Associate', label: 'entry_level' },
  { title: 'Junior Product Designer', label: 'entry_level' },
  { title: 'Jr. Accountant', label: 'entry_level' },
  { title: 'Entry Level Sales Representative', label: 'entry_level' },
  // not early career, some that look like it
  { title: 'Senior Software Engineer', label: null },
  { title: 'Staff Machine Learning Engineer', label: null },
  { title: 'Internal Tools Engineer', label: null },
  { title: 'Head of Internships', label: null },
  { title: 'Intern Recruiter', label: null },
  { title: 'University Recruiter, Interns', label: null },
  { title: 'Director of Graduate Admissions', label: null },
  { title: 'Graduate Student Researcher Coordinator', label: null },
  { title: 'Campus Security Officer', label: null },
  { title: 'Engineering Manager, Growth', label: null },
  { title: 'Product Manager', label: null },
  { title: 'Senior Data Analyst', label: null },
  { title: 'Account Executive', label: null },
  { title: 'Cooperative Bank Teller Supervisor', label: null },
  { title: 'Program Manager, Early Childhood Education', label: null },
];

const BODIES: readonly Body[] = [
  {
    text: 'Join a friendly team and learn from your peers. No prior experience is needed.',
    years: null,
  },
  {
    text: 'You will ship features every week. Requirements: 3+ years of professional experience.',
    years: 3,
  },
  {
    text: 'We have 12 years of experience serving customers. You bring curiosity and care.',
    years: null,
  },
  { text: 'Minimum of five years of relevant experience. A degree is a plus.', years: 5 },
  { text: 'Ideal for someone with 0-2 years of experience who wants to grow.', years: 0 },
  { text: 'Requires 1 year of experience with SQL. Our office is in Denver.', years: 1 },
  {
    text: 'Candidates should have at least two years of hands-on experience with Python.',
    years: 2,
  },
];

/** The seeds crossed with 7 bodies, cut to the first 300. */
export const LABELLED: readonly LabelledPosting[] = SEEDS.flatMap((s) =>
  BODIES.map((b) => ({ title: s.title, text: b.text, label: s.label, years: b.years })),
).slice(0, 300);
