/**
 * The systems where we fill and the person sends (T-754 D1), as the step bundle sees them.
 *
 * The lists live in packages/contracts (`PERSON_SENDS_SYSTEMS`, `PERSON_SENDS_S3_KEYS`). They are
 * repeated here so the script that runs in a hiring site's page imports nothing but this folder and
 * the value-free page reader; `systems.test.ts` fails when the two differ.
 */
export const STEP_SYSTEMS = [
  'smartrecruiters',
  'workable',
  'paylocity',
  'workday',
  'taleo',
  'oracle_recruiting',
  'icims',
] as const;
export type StepSystem = (typeof STEP_SYSTEMS)[number];

/** Sensitive answer keys that may be asked for on these systems (design D10). Empty on purpose. */
export const STEP_S3_KEYS: readonly string[] = Object.freeze([]);
