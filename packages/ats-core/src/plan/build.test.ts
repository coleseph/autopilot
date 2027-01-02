import { describe, expect, it } from 'vitest';
import type { FormField, FormSchema } from '../form/schema.js';
import { buildFillPlan, redactPlan } from './build.js';
import type { FieldAnswer, FillContext, RefValue } from './types.js';

function field(over: Partial<FormField> & Pick<FormField, 'key' | 'family'>): FormField {
  return {
    signature: `sig:${over.key}`,
    label: over.key,
    answerType: 'text',
    options: [],
    required: false,
    section: 'custom',
    sensitivity: 'S1',
    ...over,
  };
}
const schema = (...fields: FormField[]): FormSchema => ({
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields,
});
function ctx(answers: [string, FieldAnswer][], refs: [string, RefValue][] = []): FillContext {
  return { answers: new Map(answers), refs: new Map(refs), files: new Map() };
}
const ref = (r: string, exact = true, intent = 'x'): FieldAnswer => ({
  intent,
  exact,
  prepared: { kind: 'ref', ref: r, source: 'account' },
});

const GENDER = field({
  key: 'job_application[gender]',
  family: 'single',
  section: 'eeoc',
  sensitivity: 'S3',
  knownIntent: 'eeo_gender',
  options: [
    { label: 'Female', value: '2' },
    { label: 'Decline to self-identify', value: '4' },
  ],
});

describe('buildFillPlan', () => {
  it('places a text value and keeps the source', () => {
    const plan = buildFillPlan(
      schema(field({ key: 'first_name', family: 'text', required: true })),
      ctx(
        [['sig:first_name', ref('r1', true, 'first_name')]],
        [['r1', { value: 'Ada', sensitivity: 'S1', intent: 'first_name' }]],
      ),
    );
    expect(plan.ops).toEqual([
      expect.objectContaining({ kind: 'type', value: 'Ada', source: 'account', sensitivity: 'S1' }),
    ]);
    expect(plan.complete).toBe(true);
  });

  it('sends a required field with no answer to needs-you and skips an optional one', () => {
    const plan = buildFillPlan(
      schema(
        field({ key: 'a', family: 'text', required: true }),
        field({ key: 'b', family: 'text' }),
      ),
      ctx([]),
    );
    expect(plan.needsYou).toEqual([
      expect.objectContaining({ signature: 'sig:a', reason: 'no_answer', required: true }),
    ]);
    expect(plan.skipped).toEqual([{ signature: 'sig:b', reason: 'no_answer' }]);
    expect(plan.complete).toBe(false);
  });

  it('never truncates a value over maxLength', () => {
    const plan = buildFillPlan(
      schema(field({ key: 'a', family: 'text', maxLength: 3 })),
      ctx([
        [
          'sig:a',
          {
            intent: 'x',
            exact: false,
            prepared: { kind: 'value', value: 'abcd', source: 'composed', factIds: ['f'] },
          },
        ],
      ]),
    );
    expect(plan.ops).toEqual([]);
    expect(plan.needsYou[0]?.reason).toBe('too_long');
  });

  it('maps choices to option labels exactly, and booleans to Yes/No', () => {
    const yn = field({
      key: 'q',
      family: 'single',
      options: [
        { label: 'Yes', value: '1' },
        { label: 'No', value: '0' },
      ],
    });
    const multi = field({
      key: 'm',
      family: 'multi',
      options: ['TypeScript', 'SQL', 'Go'].map((l) => ({ label: l, value: l })),
    });
    const plan = buildFillPlan(
      schema(yn, multi),
      ctx([
        [
          'sig:q',
          {
            intent: 'x',
            exact: false,
            prepared: { kind: 'value', value: false, source: 'derived', factIds: [] },
          },
        ],
        [
          'sig:m',
          {
            intent: 'y',
            exact: false,
            prepared: {
              kind: 'value',
              value: ['sql', 'typescript'],
              source: 'derived',
              factIds: [],
            },
          },
        ],
      ]),
    );
    expect(plan.ops).toEqual([
      expect.objectContaining({ kind: 'choose', option: 'No' }),
      expect.objectContaining({ kind: 'choose_many', options: ['SQL', 'TypeScript'] }),
    ]);
  });

  it('sends an unmapped option to needs-you instead of guessing', () => {
    const plan = buildFillPlan(
      schema({ ...GENDER, sensitivity: 'S1', section: 'custom' }),
      ctx(
        [['sig:job_application[gender]', ref('r', true, 'eeo_gender')]],
        [['r', { value: 'Woman', sensitivity: 'S1', intent: 'eeo_gender' }]],
      ),
    );
    expect(plan.needsYou[0]?.reason).toBe('option_unmapped');
  });

  it('refuses to uncheck a required consent', () => {
    const plan = buildFillPlan(
      schema(field({ key: 'gdpr', family: 'boolean', required: true })),
      ctx(
        [['sig:gdpr', ref('r', true, 'privacy_consent')]],
        [['r', { value: false, sensitivity: 'S1', intent: 'privacy_consent' }]],
      ),
    );
    expect(plan.needsYou[0]?.reason).toBe('consent_not_given');
  });

  describe('S3 rule (TM-TLR-03)', () => {
    const s3Ref: RefValue = {
      value: 'Decline to self-identify',
      sensitivity: 'S3',
      intent: 'eeo_gender',
    };

    it('fills an S3 field from an exact intent match', () => {
      const plan = buildFillPlan(
        schema(GENDER),
        ctx([[GENDER.signature, ref('r', true, 'eeo_gender')]], [['r', s3Ref]]),
      );
      expect(plan.ops).toEqual([
        expect.objectContaining({
          kind: 'choose',
          option: 'Decline to self-identify',
          sensitivity: 'S3',
        }),
      ]);
    });

    it.each([
      ['a fuzzy mapping', ref('r', false, 'eeo_gender')],
      ['a different intent', ref('r', true, 'eeo_race')],
      [
        'a composed value',
        {
          intent: 'eeo_gender',
          exact: true,
          prepared: { kind: 'value', value: 'Female', source: 'composed', factIds: ['f'] },
        },
      ],
    ] as [string, FieldAnswer][])('refuses %s', (_name, answer) => {
      const plan = buildFillPlan(schema(GENDER), ctx([[GENDER.signature, answer]], [['r', s3Ref]]));
      expect(plan.ops).toEqual([]);
      expect(plan.needsYou[0]?.reason).toBe('s3_not_exact');
    });

    it('refuses a ref whose stored intent differs from the mapped intent', () => {
      const plan = buildFillPlan(
        schema(GENDER),
        ctx(
          [[GENDER.signature, ref('r', true, 'eeo_gender')]],
          [['r', { ...s3Ref, intent: 'eeo_race' }]],
        ),
      );
      expect(plan.needsYou[0]?.reason).toBe('s3_not_exact');
    });

    it('keeps an S3 value out of a custom field without an exact mapping', () => {
      const custom = field({ key: 'q', family: 'text' });
      const plan = buildFillPlan(
        schema(custom),
        ctx([['sig:q', ref('r', false, 'eeo_gender')]], [['r', s3Ref]]),
      );
      expect(plan.needsYou[0]?.reason).toBe('s3_not_exact');
    });

    it('redactPlan carries no values', () => {
      const plan = buildFillPlan(
        schema(GENDER),
        ctx([[GENDER.signature, ref('r', true, 'eeo_gender')]], [['r', s3Ref]]),
      );
      expect(JSON.stringify(redactPlan(plan))).not.toContain('Decline');
    });
  });

  it('never plans two fields that share a signature', () => {
    const a = field({ key: 'a', family: 'text', signature: 'same' });
    const b = field({ key: 'b', family: 'text', signature: 'same' });
    const plan = buildFillPlan(
      schema(a, b),
      ctx([
        [
          'same',
          {
            intent: 'x',
            exact: false,
            prepared: { kind: 'value', value: 'v', source: 'derived', factIds: [] },
          },
        ],
      ]),
    );
    expect(plan.ops).toEqual([]);
    expect(plan.needsYou[0]?.reason).toBe('duplicate_signature');
  });

  it('sends unsupported fields to needs-you when required', () => {
    const plan = buildFillPlan(
      schema(field({ key: 'u', family: 'unsupported', required: true })),
      ctx([]),
    );
    expect(plan.needsYou[0]?.reason).toBe('unsupported_field');
  });

  it('T-853 D4: a self-ID question with no saved answer is never filled, whatever onboarding left open', () => {
    // Onboarding may leave the standard questions for later; the fill never guesses one.
    const optional = { ...GENDER, signature: 'sig:gender_optional' };
    const plan = buildFillPlan(schema({ ...GENDER, required: true }, optional), ctx([]));
    expect(plan.ops).toEqual([]);
    expect(plan.needsYou).toEqual([
      expect.objectContaining({ signature: GENDER.signature, reason: 'no_answer', required: true }),
    ]);
    expect(plan.skipped).toEqual([{ signature: 'sig:gender_optional', reason: 'no_answer' }]);
    expect(plan.complete).toBe(false);
  });
});
