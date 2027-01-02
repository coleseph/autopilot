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
 * The vendors' domains that application forms of these systems live under. The send gate refuses
 * any address under one of them by name (design D2). This is not the list a fill may run on: that
 * is narrower, per system, in each adapter's `tenant.ts` (design D12).
 */
export const PERSON_SENDS_FORM_DOMAINS: Readonly<Record<PersonSendsSystem, readonly string[]>> = {
  smartrecruiters: ['smartrecruiters.com'],
  workable: ['workable.com'],
  paylocity: ['paylocity.com'],
  workday: ['myworkdayjobs.com', 'myworkdaysite.com', 'workday.com'],
  taleo: ['taleo.net'],
  oracle_recruiting: ['oraclecloud.com'],
  icims: ['icims.com'],
};

/** The person-sends system whose vendor domain holds this host, or null. Label-boundary match. */
export function personSendsSystemOfHost(host: string): PersonSendsSystem | null {
  const h = host.toLowerCase().replace(/\.$/u, '');
  for (const system of PERSON_SENDS_SYSTEMS) {
    if (PERSON_SENDS_FORM_DOMAINS[system].some((d) => h === d || h.endsWith(`.${d}`)))
      return system;
  }
  return null;
}

/**
 * The sensitive answers that may be filled on these systems (design D10): none, by cole's decision
 * of 2027-01-01 ("Yes, but not the sensitive answers"). These sites may store an answer with the
 * employer before the person presses Submit, so questions on race, gender, disability, veteran
 * status, criminal record and birth date are never filled here and are listed as the person's to
 * answer. The browser and the server both read this one list, and tests pin it empty. Adding a key
 * needs a new decision by cole and a change to ADR-0040, not a code review alone.
 */
export const PERSON_SENDS_S3_KEYS: readonly string[] = Object.freeze([]);

/** What is never filled or pressed on these systems, whatever a mapping says (design D9). */
export const NEVER_FILL_CLASSES = ['id_number', 'signature', 'certification', 'consent'] as const;
export type NeverFillClass = (typeof NEVER_FILL_CLASSES)[number];
