/**
 * T-968 part 4: what the listing worker decides from a stored form version and the job text (D5, D9).
 * The worker's own test (apps/workers/src/employer-listing) runs these against a real database.
 */
import { describe, expect, it } from 'vitest';
import {
  checkCompiledForm,
  compileNativeForm,
  CURRENT_SELF_ID_BLOCK,
  descriptionAsks,
  EMPLOYER_LIBRARY,
  nearVerdict,
  QUESTION_RULES,
  RULE_EXAMPLES,
  type NativeFormDraft,
} from '../employer/index.js';

const TX = ['US-TX'];
const custom = (label: string, options?: string[]) => ({
  kind: 'custom' as const,
  id: 'q1',
  type: options === undefined ? ('short_text' as const) : ('single' as const),
  label,
  required: true,
  ...(options === undefined ? {} : { options }),
});
const everyQuestion: NativeFormDraft = {
  libraryVersion: 1,
  questions: [
    ...EMPLOYER_LIBRARY.map((e, i) => ({
      kind: 'library' as const,
      id: `l${String(i)}`,
      intent: e.intent,
      required: i % 2 === 0,
    })),
    custom('Which shift suits you?', ['Day', 'Night']),
  ],
  selfId: true,
};
const compiled = (draft: NativeFormDraft = everyQuestion) =>
  // As the database gives it back: through JSON.
  JSON.parse(JSON.stringify(compileNativeForm(draft))) as ReturnType<typeof compileNativeForm>;

describe('T-968 part 4: a stored form version', () => {
  it('is sound when our compiler made it, with every library question and the self-ID block', () => {
    const r = checkCompiledForm(compiled(), TX);
    expect(r.sound).toBe(true);
    expect(r.custom).toEqual([
      { id: 'q1', text: 'Which shift suits you?\nDay\nNight', result: { verdict: 'allow' } },
    ]);
  });

  it('is not sound when anything in it is not ours', () => {
    const base = compiled();
    const hashed = (fields: typeof base.schema.fields) => ({
      ...base,
      schema: { ...base.schema, fields },
    });
    const [first, ...rest] = base.schema.fields;
    if (first === undefined) throw new Error('no field');
    const changed: Record<string, Parameters<typeof checkCompiledForm>[0]> = {
      'another hash': { ...base, contentHash: '0'.repeat(64) },
      'the certifying flag turned off': { ...base, certifies: !base.certifies },
      'a reworded library question': hashed([{ ...first, label: 'Your bank PIN' }, ...rest]),
      'the block named but its questions gone': hashed(
        base.schema.fields.filter((f) => !f.key.startsWith('selfid_')),
      ),
      'an unknown block': { ...base, selfIdBlock: 'us-1999-1' },
      'the block unnamed': { ...base, selfIdBlock: null },
      'no form at all': { ...base, schema: { ats: 'autopilot' } },
    };
    for (const [what, version] of Object.entries(changed))
      expect(checkCompiledForm(version, TX).sound, what).toBe(false);
    expect(base.selfIdBlock).toBe(CURRENT_SELF_ID_BLOCK);
  });

  it('a wrong hash cannot be hidden by matching fields, nor a changed field by a matching hash', async () => {
    const { nativeFormHash } = await import('../employer/form.js');
    const base = compiled();
    const [first, ...rest] = base.schema.fields;
    if (first === undefined) throw new Error('no field');
    const schema = { ...base.schema, fields: [{ ...first, label: 'Your bank PIN' }, ...rest] };
    const forged = { ...base, schema, contentHash: nativeFormHash(schema) };
    expect(checkCompiledForm(forged, TX).sound).toBe(false);
  });

  it('gives the register’s verdict for the places the job is in now', () => {
    const v = compiled({
      libraryVersion: 1,
      questions: [custom('Do you consent to a background check?')],
      selfId: false,
    });
    expect(checkCompiledForm(v, TX).custom[0]?.result.verdict).toBe('flag');
    expect(checkCompiledForm(v, ['US-CA']).custom[0]?.result.verdict).toBe('block');
  });
});

describe('T-968 part 4: asks in the job text', () => {
  it.each([
    ['Please send us your salary history.', 'salary_history'],
    ['To apply, include your date of birth and a photo.', 'date_of_birth'],
    ['About you\n- Tell us your current salary', 'salary_history'],
    ['How old are you?', 'date_of_birth'],
    ['You must provide your social security number.', 'government_id'],
    ['Have you ever been convicted of a felony?', 'criminal_history'],
  ])('%s', (text, rule) => {
    expect(descriptionAsks(text, TX).map((a) => a.rule)).toEqual([rule]);
  });

  it.each([
    'We offer health insurance, a pension and a yearly medical check.',
    'We do not discriminate on the basis of race, religion, sexual orientation or marital status.',
    'All applicants are considered without regard to veteran status. Send your resume today.',
    'Please do not include your date of birth.',
    'You will build software for hospitals that manage medical history.',
    'Our salary history tool is used by 400 companies.',
    'Send your resume and a short note about a project you liked.',
    'A background check is part of this role.',
  ])('is quiet about: %s', (text) => {
    expect(descriptionAsks(text, ['US-*'])).toEqual([]);
  });

  it('names a rule once, with the sentence that asks', () => {
    const asks = descriptionAsks(
      'Great team. Please send your pay history. Also, include your salary history!',
      TX,
    );
    expect(asks).toEqual([{ rule: 'salary_history', sentence: 'Please send your pay history.' }]);
  });
});

describe('T-968 AC 2: the embedding half of the register', () => {
  const scores = (by: Record<string, number>) => RULE_EXAMPLES.map((e) => by[e.rule] ?? 0.1);

  it('every rule has example wordings to compare with', () => {
    const covered = new Set(RULE_EXAMPLES.map((e) => e.rule));
    expect(QUESTION_RULES.map((r) => r.code).filter((c) => !covered.has(c))).toEqual([]);
  });

  it('refuses at 0.90, asks a person from 0.75, and lets the rest through', () => {
    expect(nearVerdict(scores({ salary_history: 0.9 }), TX)).toEqual({
      kind: 'blocked',
      rule: 'salary_history',
    });
    expect(nearVerdict(scores({ salary_history: 0.89 }), TX)?.kind).toBe('near');
    expect(nearVerdict(scores({ salary_history: 0.75 }), TX)?.kind).toBe('near');
    expect(nearVerdict(scores({ salary_history: 0.7499 }), TX)).toBeNull();
  });

  it('a flagged rule counts as a block only where the register says so', () => {
    const s = scores({ background_check_timing: 0.95 });
    expect(nearVerdict(s, TX)).toEqual({ kind: 'flagged', rule: 'background_check_timing' });
    expect(nearVerdict(s, ['US-CA'])?.kind).toBe('blocked');
    expect(nearVerdict(scores({ background_check_timing: 0.8 }), TX)).toBeNull();
  });

  it('a blocked rule wins over a closer flagged one', () => {
    const s = scores({ background_check_timing: 0.99, criminal_history: 0.91 });
    expect(nearVerdict(s, TX)).toEqual({ kind: 'blocked', rule: 'criminal_history' });
  });

  it('never decides from missing or broken vectors', () => {
    expect(() => nearVerdict([0.1], TX)).toThrow();
    expect(() =>
      nearVerdict(
        RULE_EXAMPLES.map(() => Number.NaN),
        TX,
      ),
    ).toThrow();
  });
});
