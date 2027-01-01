/**
 * "Where are you now?" (T-854): the five answers, and the month a student finishes or finished.
 * One place for the list; the profile preferences store it, the search reads it. Nothing is
 * inferred from age, and a date of birth is never asked.
 */
export const CAREER_STAGES = [
  'student',
  'recent_graduate',
  'working',
  'between_jobs',
  'changing_field',
] as const;
export type CareerStage = (typeof CAREER_STAGES)[number];

/** A graduation month as `YYYY-MM`, years 1990 to 2099. */
export const GRADUATION_MONTH = /^(199\d|20\d\d)-(0[1-9]|1[0-2])$/u;
