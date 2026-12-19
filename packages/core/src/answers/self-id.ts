/**
 * Voluntary self-identification (T-206, doc 07 section 1 step 4, ADR-0013). Every question needs an
 * explicit choice: nothing is pre-selected, and "I don't wish to answer" is always offered. These are
 * S3 intents: stored encrypted, never sent to a model, never listed.
 */
export const DECLINE = 'decline';

export interface SelfIdOption {
  readonly id: string;
  readonly label: string;
}

export interface SelfIdQuestion {
  /** Matches the S3 intent key in the question-intent taxonomy. */
  readonly intentKey: string;
  readonly label: string;
  /** Why it is asked and how it is used; shown before the choices. */
  readonly explanation: string;
  readonly multi: boolean;
  /** Onboarding cannot complete until this is answered (declining counts). */
  readonly required: boolean;
  readonly options: readonly SelfIdOption[];
}

const DECLINE_OPTION: SelfIdOption = { id: DECLINE, label: "I don't wish to answer" };

const WHY =
  'Employers in the US ask this on a voluntary basis for government equal-opportunity reporting. ' +
  'It is kept encrypted, never shown to AI, and used only to fill the same question on applications. ' +
  'You can decline, and you can change it any time.';

export const SELF_ID_QUESTIONS: readonly SelfIdQuestion[] = [
  {
    intentKey: 'eeo_gender',
    label: 'Gender',
    explanation: WHY,
    multi: false,
    required: true,
    options: [
      { id: 'male', label: 'Male' },
      { id: 'female', label: 'Female' },
      { id: 'non_binary', label: 'Non-binary' },
      DECLINE_OPTION,
    ],
  },
  {
    intentKey: 'eeo_race',
    label: 'Race and ethnicity',
    explanation: WHY,
    multi: true,
    required: true,
    options: [
      { id: 'american_indian_alaska_native', label: 'American Indian or Alaska Native' },
      { id: 'asian', label: 'Asian' },
      { id: 'black_african_american', label: 'Black or African American' },
      {
        id: 'native_hawaiian_pacific_islander',
        label: 'Native Hawaiian or Other Pacific Islander',
      },
      { id: 'white', label: 'White' },
      DECLINE_OPTION,
    ],
  },
  {
    intentKey: 'eeo_hispanic_latino',
    label: 'Hispanic or Latino',
    explanation: WHY,
    multi: false,
    required: true,
    options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }, DECLINE_OPTION],
  },
  {
    intentKey: 'veteran_status',
    label: 'Veteran status',
    explanation: WHY,
    multi: false,
    required: true,
    options: [
      { id: 'protected_veteran', label: 'I identify as one or more protected veteran categories' },
      { id: 'not_protected_veteran', label: 'I am not a protected veteran' },
      DECLINE_OPTION,
    ],
  },
  {
    intentKey: 'disability_status',
    label: 'Disability status',
    explanation: WHY,
    multi: false,
    required: true,
    options: [
      { id: 'yes', label: 'Yes, I have a disability or have had one' },
      { id: 'no', label: 'No, I do not have a disability' },
      DECLINE_OPTION,
    ],
  },
  {
    intentKey: 'eeo_transgender',
    label: 'Transgender identity',
    explanation: WHY,
    multi: false,
    required: false,
    options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }, DECLINE_OPTION],
  },
  {
    intentKey: 'eeo_sexual_orientation',
    label: 'Sexual orientation',
    explanation: WHY,
    multi: false,
    required: false,
    options: [
      { id: 'heterosexual', label: 'Heterosexual' },
      { id: 'gay_lesbian', label: 'Gay or lesbian' },
      { id: 'bisexual', label: 'Bisexual' },
      { id: 'other', label: 'Another orientation' },
      DECLINE_OPTION,
    ],
  },
];

const BY_KEY = new Map(SELF_ID_QUESTIONS.map((q) => [q.intentKey, q]));

export function selfIdQuestion(intentKey: string): SelfIdQuestion | undefined {
  return BY_KEY.get(intentKey);
}

export const REQUIRED_SELF_ID_KEYS: readonly string[] = SELF_ID_QUESTIONS.filter(
  (q) => q.required,
).map((q) => q.intentKey);

export type SelfIdCheck =
  | { ok: true; choices: string[] }
  | {
      ok: false;
      code: 'unknown_question' | 'empty' | 'unknown_option' | 'decline_with_others' | 'too_many';
    };

/** Normalizes and validates a submitted choice. Declining must stand alone. */
export function checkSelfIdChoices(intentKey: string, submitted: readonly string[]): SelfIdCheck {
  const q = BY_KEY.get(intentKey);
  if (!q) return { ok: false, code: 'unknown_question' };
  const choices = [...new Set(submitted)];
  if (choices.length === 0) return { ok: false, code: 'empty' };
  const valid = new Set(q.options.map((o) => o.id));
  if (choices.some((c) => !valid.has(c))) return { ok: false, code: 'unknown_option' };
  if (choices.length > 1 && !q.multi) return { ok: false, code: 'too_many' };
  if (choices.includes(DECLINE) && choices.length > 1) {
    return { ok: false, code: 'decline_with_others' };
  }
  return { ok: true, choices: choices.sort() };
}

/** Which required questions are still unanswered. Onboarding completes when this is empty. */
export function missingRequired(answeredKeys: ReadonlySet<string>): string[] {
  return REQUIRED_SELF_ID_KEYS.filter((k) => !answeredKeys.has(k));
}
