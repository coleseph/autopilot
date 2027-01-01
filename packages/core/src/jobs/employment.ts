/**
 * Employment type (T-830): full-time, part-time, contract, internship or temporary. A hiring system
 * that states the type wins; only then are the title's own words read. Nothing is guessed: a posting
 * that says nothing has no type, so a person who chose "contract" never loses a job over it, and
 * is never shown a job stated as another type. Pure.
 */
import type { EmploymentType } from '@autopilot/contracts';

export type { EmploymentType };

/** Where a stored type came from: the hiring system's own field, or the title's words. */
export type EmploymentTypeSource = 'ats' | 'title';

const INTERN = /\binterns?(hip)?s?\b/i;
const CONTRACT =
  /\b(contractor|freelance|contract[- ]to[- ]hire)\b|\(\s*contract\s*\)|[-–—,|/:]\s*contract\s*$|\bcontract\s+(role|position|basis)\b|\b\d+[- ]months?\s+contract\b/i;
const TEMPORARY = /\b(temporary|seasonal)\b|\(\s*temp\s*\)/i;
const PART_TIME = /\bpart[- ]?time\b/i;
const FULL_TIME = /\bfull[- ]?time\b/i;

/**
 * The type the title itself states, or null. The first match in this order wins: an internship
 * that is also "part-time" is an internship, a contract that is "full-time" is a contract.
 */
export function employmentTypeFromTitle(title: string): EmploymentType | null {
  if (INTERN.test(title)) return 'internship';
  if (CONTRACT.test(title)) return 'contract';
  if (TEMPORARY.test(title)) return 'temporary';
  if (PART_TIME.test(title)) return 'part_time';
  if (FULL_TIME.test(title)) return 'full_time';
  return null;
}

/** What the rules store: the stated type when there is one, else the title's. */
export function readEmploymentType(
  stated: EmploymentType | null | undefined,
  title: string,
): { type: EmploymentType; source: EmploymentTypeSource } | null {
  if (stated !== null && stated !== undefined) return { type: stated, source: 'ats' };
  const fromTitle = employmentTypeFromTitle(title);
  return fromTitle === null ? null : { type: fromTitle, source: 'title' };
}
