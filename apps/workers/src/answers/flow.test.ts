import type { FormSchema } from '@autopilot/ats-core';
import type { IntentResolverRow } from '@autopilot/db';
import { describe, expect, it } from 'vitest';
import type { FieldIntent } from '../apply/fields.js';
import { prepFields } from './flow.js';

const schema: FormSchema = {
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields: ['f:1', 'f:2', 'f:3'].map((signature) => ({
    key: signature,
    signature,
    label: `Question ${signature}`,
    family: 'text',
    answerType: 'text',
    options: [],
    required: true,
    section: 'standard',
    sensitivity: 'S1',
  })),
};
const intent = (signature: string, intentKey: string, exact: boolean): FieldIntent => ({
  signature,
  intentKey,
  method: exact ? 'vendor' : 'lexicon',
  confidence: 1,
  exact,
  trust: exact ? 'exact' : 'suggested',
});
const row = (key: string, sensitivity: 'S1' | 'S3'): IntentResolverRow => ({
  info: { key, rule: 'account_only', risk: 'risky', sensitivity },
  account: { ref: `answer:${key}` },
});

describe('prepFields (T-408)', () => {
  it('drops S3 refs unless the mapping is exact, and fails closed on unknown intents', () => {
    const fields = prepFields(
      schema,
      [
        intent('f:1', 'eeo_gender', true),
        intent('f:2', 'eeo_gender', false),
        intent('f:3', 'x_unknown', true),
      ],
      new Map([
        ['eeo_gender', row('eeo_gender', 'S3')],
        ['x_unknown', row('x_unknown', 'S1')],
      ]),
    );
    expect(fields[0]?.resolver).toEqual({ account: { ref: 'answer:eeo_gender' } });
    expect(fields[0]?.intent?.reuse).toBe('global');
    expect(fields[1]?.resolver).toEqual({});
    expect(fields[2]?.intent?.reuse).toBe('per_company');
    expect(fields[0]?.normalizedQuestion).toBe('question f 1');
  });

  it('a field without a known intent row has no intent', () => {
    const [f] = prepFields(schema, [], new Map());
    expect(f?.intent).toBeNull();
    expect(f?.resolver).toEqual({});
  });
});

describe('T-956 ask once: S3 form fields get no saved-answer key', () => {
  it('keys an unmapped S1 field, never an unmapped S3 one, even with neutral wording', () => {
    const s3 = schema.fields.map((f, i) =>
      i === 1 ? { ...f, label: 'Please select one', sensitivity: 'S3' as const } : f,
    );
    const fields = prepFields(
      { ...schema, fields: s3 },
      [],
      new Map(),
      new Map([
        ['f:1', 'Green'],
        ['f:2', 'Prefer not to say'],
      ]),
    );
    expect(fields[0]?.asked).toEqual({
      ats: 'greenhouse',
      family: 'text',
      label: 'Question f:1',
      options: [],
    });
    expect(fields[0]?.saved).toBe('Green');
    expect(fields[1]?.asked).toBeUndefined();
    expect(fields[1]?.saved).toBeUndefined();
  });
});
