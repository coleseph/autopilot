/**
 * Hiring systems where we fill the form and the person sends it (T-754, ADR-0040, D-34).
 *
 * The list is closed. A system on it is never sent to by any route: the lane is always Manual, and
 * the send gate, the send switch and every adapter refuse it. Filling there starts on the person's
 * press, covers the step on screen, and never presses Next, Save or Submit (docs/design/T-754.md).
 */
export const PERSON_SENDS_SYSTEMS = [
  'smartrecruiters',
  'workable',
  'paylocity',
  'workday',
  'taleo',
  'oracle_recruiting',
  'icims',
] as const;
export type PersonSendsSystem = (typeof PERSON_SENDS_SYSTEMS)[number];

export function isPersonSendsSystem(value: unknown): value is PersonSendsSystem {
  return typeof value === 'string' && (PERSON_SENDS_SYSTEMS as readonly string[]).includes(value);
}

/**
 * The sensitive answer keys (self-ID, disability, veteran, criminal history, birth date) that may
 * be filled on these systems, and only into an exact reviewed field (design D10). The browser table
 * and the server both read this one list. It is empty: these sites may store an answer with the
 * employer before the person presses Submit, and cole decides whether sensitive answers may be
 * filled there at all. An empty list means every sensitive answer is left to the person.
 */
export const PERSON_SENDS_S3_KEYS: readonly string[] = Object.freeze([]);

/** What is never filled or pressed on these systems, whatever a mapping says (design D9). */
export const NEVER_FILL_CLASSES = ['id_number', 'signature', 'certification', 'consent'] as const;
export type NeverFillClass = (typeof NEVER_FILL_CLASSES)[number];
