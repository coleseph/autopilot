/**
 * Which job types a person's chosen work types allow (T-830 part 4, docs/design/T-864.md). A person
 * chooses among `permanent`, `contract` and `internship` (profile_preferences.work_types); a job
 * carries one of five employment types. Full-time and part-time are permanent work, contract and
 * temporary are contract work, and an internship is its own. An empty choice allows every type.
 *
 * Only a type the posting STATES (source `ats`) may leave a job out. A type the rules read from a
 * title (source `title`) is weaker evidence and never excludes: a job whose type is only guessed
 * stays, like one that says nothing.
 */
import type { EmploymentType } from '@autopilot/contracts';

export type WorkTypeChoice = 'permanent' | 'contract' | 'internship';

const ALLOWS: Readonly<Record<WorkTypeChoice, readonly EmploymentType[]>> = {
  permanent: ['full_time', 'part_time'],
  contract: ['contract', 'temporary'],
  internship: ['internship'],
};

/** The employment types the choice allows; undefined for an empty choice, which filters nothing. */
export function employmentTypesFor(
  choice: readonly WorkTypeChoice[],
): readonly EmploymentType[] | undefined {
  if (choice.length === 0) return undefined;
  return [...new Set(choice.flatMap((c) => ALLOWS[c]))];
}

/** The type a posting states, or null: what `jobs.employment_type` holds when its source is `ats`. */
export function statedEmploymentType(type: string | null, source: string | null): string | null {
  return source === 'ats' ? type : null;
}
