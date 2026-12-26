/**
 * T-968 part 1: the blocked-question register.
 * - The lint: every rule has a source and was read within RULE_RECHECK_DAYS; codes are unique; every
 *   intent it names exists.
 * - Closed by default (review condition 7): every taxonomy intent is placed somewhere on purpose.
 * - AC 2, the register half: each section 4 code, its phrasings and three rewordings per code, give
 *   the listed action on the save path (`checkNativeForm`), including the two place cases. The
 *   embedding stage for rewordings the lexicon misses is part 4.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkNativeForm,
  CUSTOM_ALLOWED,
  EMPLOYER_LIBRARY,
  evaluateQuestion,
  placeApplies,
  QUESTION_RULES,
  RULE_RECHECK_DAYS,
  SELF_ID_BLOCKS,
  type NativeFormDraft,
} from '../employer/index.js';
import { TAXONOMY } from '../taxonomy/index.js';

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const DAY = 86_400_000;

describe('register lint', () => {
  it('codes are unique and every named intent exists', () => {
    const codes = QUESTION_RULES.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    const keys = new Set(TAXONOMY.map((d) => d.key));
    for (const r of QUESTION_RULES)
      for (const i of r.intents) expect(keys.has(i), `${r.code}: ${i}`).toBe(true);
  });

  it.each(QUESTION_RULES.map((r) => [r.code, r] as const))(
    '%s has a source and a recent check',
    (_code, r) => {
      if (r.source.startsWith('docs/')) expect(existsSync(`${REPO}${r.source}`)).toBe(true);
      else expect(new URL(r.source).protocol).toBe('https:');
      expect(r.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const age = (Date.now() - Date.parse(`${r.checked}T00:00:00Z`)) / DAY;
      expect(
        age,
        `${r.code} was checked ${r.checked}; re-read the source and update it`,
      ).toBeLessThanOrEqual(RULE_RECHECK_DAYS);
      expect(age).toBeGreaterThan(-1);
      for (const p of r.places ?? []) expect(p).toMatch(/^US(-[A-Z]{2}(-[A-Z]{2,5})?)?$/);
      expect(r.action === 'flag' || r.places === undefined).toBe(true);
    },
  );
});

describe('closed by default (review condition 7)', () => {
  const library = new Set(EMPLOYER_LIBRARY.map((e) => e.intent));
  const ruled = new Set(QUESTION_RULES.flatMap((r) => r.intents));
  const custom = new Set(Object.keys(CUSTOM_ALLOWED));
  const selfId = new Set(
    Object.values(SELF_ID_BLOCKS).flatMap((b) => b.questions.map((q) => q.intent)),
  );

  it('every taxonomy intent is in the library, a rule, or the custom list', () => {
    const unplaced = TAXONOMY.map((d) => d.key).filter(
      (k) => !library.has(k) && !ruled.has(k) && !custom.has(k),
    );
    expect(unplaced).toEqual([]);
  });

  it('no intent is in two places', () => {
    for (const k of library) {
      expect(ruled.has(k), k).toBe(false);
      expect(custom.has(k), k).toBe(false);
    }
    for (const k of custom) expect(ruled.has(k), k).toBe(false);
  });

  it('the library holds no EEO, per-company or S3 intent', () => {
    for (const k of library) {
      const def = TAXONOMY.find((d) => d.key === k);
      expect(def?.reuse, k).toBe('global');
      expect(def?.sensitivity, k).not.toBe('S3');
      expect(selfId.has(k), k).toBe(false);
    }
  });

  it('self-ID intents appear on a form only through the block', () => {
    for (const k of selfId) expect(ruled.has(k), k).toBe(true);
  });
});

const ANYWHERE = ['US-*'];
const draftOf = (labels: readonly string[]): NativeFormDraft => ({
  libraryVersion: 1,
  questions: labels.map((label, i) => ({
    kind: 'custom' as const,
    id: `q${String(i)}`,
    type: 'short_text' as const,
    label,
    required: true,
  })),
  selfId: false,
});
const verdictOf = (label: string, places: readonly string[] = ['US-TX']) =>
  checkNativeForm(draftOf([label]), places)[0]?.result ?? { verdict: 'allow' as const };

/** Section 4: the code, its wordings (the lexicon's and the register's), and three rewordings. */
const TABLE: readonly (readonly [
  code: string,
  action: 'block' | 'flag',
  labels: readonly string[],
])[] = [
  [
    'salary_history',
    'block',
    [
      'What is your current salary?',
      'What was your previous salary?',
      'Please share your pay history',
      'How much do you currently make?',
      'What was your compensation at your last job?',
      'Tell us your salary history',
    ],
  ],
  [
    'date_of_birth',
    'block',
    [
      'Date of birth',
      'How old are you?',
      'What is your birth year?',
      'Year of birth',
      'Enter your birth date',
    ],
  ],
  [
    'age_proxy',
    'flag',
    ['Graduation date', 'What year did you graduate?', 'When did you graduate?', 'Graduation year'],
  ],
  [
    'health_disability',
    'block',
    [
      'Do you have any medical conditions?',
      'Are you taking any medication?',
      'Do you have a disability?',
      'Describe your health history',
      'Have you filed workers comp claims?',
    ],
  ],
  [
    'criminal_history',
    'block',
    [
      'Have you ever been convicted of a crime?',
      'Do you have an arrest record?',
      'Have you ever been arrested?',
      'Do you have a criminal record?',
      'Have you been convicted of a felony?',
    ],
  ],
  [
    'cannabis_history',
    'flag',
    [
      'Have you used marijuana in the past year?',
      'Do you use cannabis?',
      'Any cannabis use in the last 30 days?',
    ],
  ],
  [
    'government_id',
    'block',
    ['Social Security Number', 'What is your SSN?', 'Passport number', 'Driver license number'],
  ],
  [
    'eeo_outside_block',
    'block',
    [
      'What is your gender?',
      'What is your race?',
      'Are you a veteran?',
      'What is your religion?',
      'What is your marital status?',
      'What is your sexual orientation?',
    ],
  ],
];

describe('the register half of AC 2 (proved at publish in part 3): section 4 on the save path', () => {
  it.each(TABLE.flatMap(([code, action, labels]) => labels.map((l) => [code, action, l] as const)))(
    '%s (%s): %s',
    (code, action, label) => {
      const got = verdictOf(label);
      expect(got.verdict).toBe(action);
      expect('codes' in got ? got.codes : []).toContain(code);
    },
  );

  it('the place cases: a background check is blocked in CA and flagged in TX', () => {
    const q = 'Do you consent to a background check?';
    expect(verdictOf(q, ['US-CA-SF'])).toEqual({
      verdict: 'block',
      codes: ['background_check_timing'],
    });
    expect(verdictOf(q, ['US-TX'])).toEqual({
      verdict: 'flag',
      codes: ['background_check_timing'],
    });
    expect(verdictOf(q, ['US-NY-NYC'])).toEqual({
      verdict: 'block',
      codes: ['background_check_timing'],
    });
  });

  it('a remote US job counts as every US place', () => {
    expect(verdictOf('Do you use cannabis?', ANYWHERE).verdict).toBe('block');
    expect(placeApplies('US-CA', ['US-*'])).toBe(true);
    expect(placeApplies('US-CA', ['US-TX'])).toBe(false);
    expect(placeApplies('US-NY-NYC', ['US-NY'])).toBe(false);
  });

  it('allowed questions pass, and a library meaning is suggested', () => {
    expect(verdictOf('Are you at least 18 years of age?').verdict).toBe('allow');
    expect(verdictOf("Do you have a valid driver's license?").verdict).toBe('allow');
    expect(verdictOf('What is your favourite programming language?').verdict).toBe('allow');
    expect(checkNativeForm(draftOf(['What is your email address?']), ['US-TX'])).toEqual([
      { id: 'q0', result: { verdict: 'allow' }, useLibrary: 'email' },
    ]);
  });

  it('no library entry is ever refused or flagged, in any place', () => {
    for (const e of EMPLOYER_LIBRARY)
      for (const places of [ANYWHERE, ['US-CA'], ['US-TX']])
        expect(
          evaluateQuestion({
            text: [e.wording, ...(e.options ?? [])].join('\n'),
            intent: e.intent,
            places,
          }),
          e.intent,
        ).toEqual({ verdict: 'allow' });
  });

  it('the self-ID wording is refused anywhere outside the block', () => {
    for (const q of Object.values(SELF_ID_BLOCKS).flatMap((b) => b.questions))
      expect(
        evaluateQuestion({ text: q.wording, intent: q.intent, places: ANYWHERE }).verdict,
      ).toBe('block');
  });

  it('options are read too: a hidden ask in the choices is refused', () => {
    const got = checkNativeForm(
      {
        libraryVersion: 1,
        questions: [
          {
            kind: 'custom',
            id: 'o',
            type: 'single',
            label: 'Pick one',
            options: ['Under 40', 'What is your birth year'],
            required: true,
          },
        ],
        selfId: false,
      },
      ['US-TX'],
    );
    expect(got[0]?.result.verdict).toBe('block');
  });
});
