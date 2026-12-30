import { describe, expect, it } from 'vitest';
import type { FormField, FormSchema } from '../form/schema.js';
import { buildFillPlan } from './build.js';
import {
  fieldShapeOf,
  fillContextFromAnswers,
  mappingTrust,
  trustOf,
  type CachedMapping,
  type ReadyAnswerLike,
} from './context.js';

const GENDER: FormField = {
  key: 'job_application[gender]',
  signature: 'gh:eeo-1',
  label: 'Gender',
  family: 'single',
  answerType: 'single_select',
  options: [
    { label: 'Female', value: '1' },
    { label: 'Decline to self-identify', value: '2' },
  ],
  required: false,
  section: 'eeoc',
  sensitivity: 'S3',
  knownIntent: 'eeo_gender',
};
const VETERAN_CUSTOM: FormField = {
  key: 'question_7',
  signature: 'gh:custom-7',
  label: 'Are you a protected veteran?',
  description: 'As defined by VEVRAA.',
  family: 'single',
  answerType: 'yes_no',
  options: [
    { label: 'Yes', value: '1' },
    { label: 'No', value: '0' },
  ],
  required: true,
  maxLength: 10,
  section: 'custom',
  sensitivity: 'S1',
};
const SOURCE: FormField = {
  key: 'question_8',
  signature: 'gh:source',
  label: 'How did you hear about us?',
  family: 'text',
  answerType: 'text',
  options: [],
  required: false,
  section: 'custom',
  sensitivity: 'S1',
};
const schema: FormSchema = {
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields: [GENDER, VETERAN_CUSTOM, SOURCE],
};

const mapping = (over: Partial<CachedMapping>): CachedMapping => ({
  signature: 's',
  intentKey: 'x',
  confidence: 0.99,
  evidenceCount: 10,
  reviewed: false,
  ...over,
});

const row = (
  over: Partial<ReadyAnswerLike> & Pick<ReadyAnswerLike, 'fieldSignature'>,
): ReadyAnswerLike => ({
  intentKey: null,
  decision: 'stored',
  source: 'account',
  answerRef: null,
  value: null,
  factIds: [],
  ...over,
});

describe('fieldShapeOf', () => {
  it('carries no values, only the shape T-404 decides on', () => {
    expect(fieldShapeOf(VETERAN_CUSTOM)).toEqual({
      signature: 'gh:custom-7',
      type: 'yes_no',
      required: true,
      questionText: 'Are you a protected veteran?\nAs defined by VEVRAA.',
      options: ['Yes', 'No'],
      maxLength: 10,
    });
  });
});

describe('mappingTrust (AB-16)', () => {
  it('only a reviewed row is exact', () => {
    expect(mappingTrust(mapping({ reviewed: true, confidence: 0.5, evidenceCount: 0 }))).toBe(
      'exact',
    );
    expect(mappingTrust(mapping({}))).toBe('trusted');
    expect(mappingTrust(mapping({ evidenceCount: 4 }))).toBe('suggested');
    expect(mappingTrust(mapping({ confidence: 0.94 }))).toBe('suggested');
    expect(mappingTrust(mapping({ intentKey: null, reviewed: true }))).toBe('suggested');
  });
});

describe('fillContextFromAnswers', () => {
  const refs = new Map([
    [
      'r:g',
      { value: 'Decline to self-identify', sensitivity: 'S3' as const, intent: 'eeo_gender' },
    ],
    ['r:v', { value: 'No', sensitivity: 'S3' as const, intent: 'veteran_status' }],
  ]);
  const answers = [
    row({ fieldSignature: 'gh:eeo-1', intentKey: 'eeo_gender', answerRef: 'r:g' }),
    row({ fieldSignature: 'gh:custom-7', intentKey: 'veteran_status', answerRef: 'r:v' }),
    row({
      fieldSignature: 'gh:source',
      intentKey: 'how_did_you_hear',
      decision: 'derive',
      value: 'Job board',
      factIds: ['f1'],
    }),
    row({ fieldSignature: 'gh:gone', intentKey: 'x', answerRef: 'r:x' }),
  ];

  it('fixed vendor names are exact; a confident but unreviewed cache row is not', () => {
    const ctx = fillContextFromAnswers(schema, answers, {
      mappings: new Map([
        ['gh:custom-7', mapping({ signature: 'gh:custom-7', intentKey: 'veteran_status' })],
      ]),
      refs,
      files: new Map(),
    });
    expect(ctx.answers.get('gh:eeo-1')?.exact).toBe(true);
    expect(ctx.answers.get('gh:custom-7')?.exact).toBe(false);
    expect(ctx.answers.has('gh:gone')).toBe(false);
    expect(ctx.answers.get('gh:source')?.prepared).toEqual({
      kind: 'value',
      value: 'Job board',
      source: 'derived',
      factIds: ['f1'],
    });
    const plan = buildFillPlan(schema, ctx);
    expect(plan.ops.map((o) => o.signature)).toEqual(['gh:eeo-1', 'gh:source']);
    expect(plan.needsYou).toEqual([
      expect.objectContaining({ signature: 'gh:custom-7', reason: 's3_not_exact' }),
    ]);
  });

  it('a reviewed cache row makes a custom question exact, so its S3 answer fills', () => {
    const ctx = fillContextFromAnswers(schema, answers, {
      mappings: new Map([
        ['gh:custom-7', mapping({ intentKey: 'veteran_status', reviewed: true })],
      ]),
      refs,
      files: new Map(),
    });
    expect(ctx.answers.get('gh:custom-7')?.exact).toBe(true);
    expect(buildFillPlan(schema, ctx).ops.map((o) => o.signature)).toContain('gh:custom-7');
  });

  it('a reviewed row for another intent, or a vendor field with another intent, is not exact', () => {
    const ctx = fillContextFromAnswers(
      schema,
      [
        row({ fieldSignature: 'gh:eeo-1', intentKey: 'eeo_race', answerRef: 'r:g' }),
        row({ fieldSignature: 'gh:custom-7', intentKey: 'veteran_status', answerRef: 'r:v' }),
      ],
      {
        mappings: new Map([
          ['gh:custom-7', mapping({ intentKey: 'disability_status', reviewed: true })],
        ]),
        refs,
        files: new Map(),
      },
    );
    expect(ctx.answers.get('gh:eeo-1')?.exact).toBe(false);
    expect(ctx.answers.get('gh:custom-7')?.exact).toBe(false);
  });

  it('maps unknown stored sources to user_answer and refless rows to needs-you', () => {
    const ctx = fillContextFromAnswers(
      schema,
      [
        row({ fieldSignature: 'gh:source', source: 'weird', answerRef: 'r' }),
        row({ fieldSignature: 'gh:eeo-1', answerRef: null }),
      ],
      { mappings: new Map(), refs, files: new Map() },
    );
    expect(ctx.answers.get('gh:source')?.prepared).toEqual({
      kind: 'ref',
      ref: 'r',
      source: 'user_answer',
    });
    expect(ctx.answers.get('gh:eeo-1')?.prepared).toEqual({
      kind: 'needs_you',
      reason: 'ref_missing',
    });
  });
});

describe('trustOf', () => {
  const f = (knownIntent?: string) => ({ signature: 's', knownIntent }) as unknown as FormField;
  const m = (over: Partial<CachedMapping>) => ({
    signature: 's',
    intentKey: 'k',
    confidence: 0.97,
    evidenceCount: 5,
    reviewed: false,
    ...over,
  });
  it('maps vendor names and cache rows to a trust level', () => {
    expect(trustOf(f('k'), 'k', undefined)).toBe('exact');
    expect(trustOf(f('other'), 'k', undefined)).toBe('suggested');
    expect(trustOf(f(), 'k', m({ reviewed: true }))).toBe('exact');
    expect(trustOf(f(), 'k', m({}))).toBe('trusted');
    expect(trustOf(f(), 'k', m({ evidenceCount: 2 }))).toBe('suggested');
    expect(trustOf(f(), 'k', m({ intentKey: 'z', reviewed: true }))).toBe('suggested');
    expect(trustOf(f(), null, m({}))).toBe('suggested');
  });
});

describe('T-410: an answer typed on the needs-you screen fills the form', () => {
  // resolveNeedsYou stores it as decision stored, no ref, the text as value, source needs_you.
  const typed = row({
    fieldSignature: 'gh:source',
    intentKey: null,
    decision: 'stored',
    source: 'needs_you',
    value: 'A friend at the company',
  });

  it('becomes a typed value, not a missing reference', () => {
    const ctx = fillContextFromAnswers(schema, [typed], {
      mappings: new Map(),
      refs: new Map(),
      files: new Map(),
    });
    expect(ctx.answers.get('gh:source')?.prepared).toEqual({
      kind: 'value',
      value: 'A friend at the company',
      source: 'user_answer',
      factIds: [],
    });
    const plan = buildFillPlan(schema, ctx);
    expect(plan.ops).toEqual([
      expect.objectContaining({
        signature: 'gh:source',
        kind: 'type',
        value: 'A friend at the company',
        source: 'user_answer',
        sensitivity: 'S2',
      }),
    ]);
  });

  it('never fills an S3 field from typed text', () => {
    const ctx = fillContextFromAnswers(
      schema,
      [{ ...typed, fieldSignature: 'gh:eeo-1', intentKey: 'eeo_gender', value: 'Female' }],
      { mappings: new Map(), refs: new Map(), files: new Map() },
    );
    const plan = buildFillPlan(schema, ctx);
    expect(plan.ops).toEqual([]);
    expect(plan.needsYou.find((n) => n.signature === 'gh:eeo-1')).toMatchObject({
      reason: 's3_not_exact',
    });
  });

  it('never fills typed text for an S3 intent, even on a field the form calls S1', () => {
    const mis = { ...typed, intentKey: 'eeo_race', value: 'Prefer to self-describe' };
    const isS3Intent = (k: string) => k.startsWith('eeo_');
    const ctx = fillContextFromAnswers(schema, [mis], {
      mappings: new Map(),
      refs: new Map(),
      files: new Map(),
      isS3Intent,
    });
    expect(ctx.answers.get('gh:source')?.prepared).toEqual({
      kind: 'needs_you',
      reason: 's3_not_exact',
    });
    expect(buildFillPlan(schema, ctx).ops).toEqual([]);
  });

  it('without an S3 test, typed text for any mapped intent is refused; an unmapped one fills', () => {
    const none = { mappings: new Map(), refs: new Map(), files: new Map() };
    const mapped = fillContextFromAnswers(schema, [{ ...typed, intentKey: 'how_heard' }], none);
    expect(mapped.answers.get('gh:source')?.prepared).toMatchObject({ kind: 'needs_you' });
    const plain = fillContextFromAnswers(schema, [typed], none);
    expect(plain.answers.get('gh:source')?.prepared).toMatchObject({ kind: 'value' });
    const allowed = fillContextFromAnswers(schema, [{ ...typed, intentKey: 'how_heard' }], {
      ...none,
      isS3Intent: () => false,
    });
    expect(allowed.answers.get('gh:source')?.prepared).toMatchObject({ kind: 'value' });
  });

  it('a stored row with neither a reference nor typed text still needs the person', () => {
    const ctx = fillContextFromAnswers(schema, [{ ...typed, value: null }], {
      mappings: new Map(),
      refs: new Map(),
      files: new Map(),
    });
    expect(ctx.answers.get('gh:source')?.prepared).toEqual({
      kind: 'needs_you',
      reason: 'ref_missing',
    });
  });
});

describe('T-956 AC 4: a saved answer to the same question fills like typed text', () => {
  it('a question_answer row is a user_answer value, S2', () => {
    const ctx = fillContextFromAnswers(
      schema,
      [row({ fieldSignature: 'gh:source', source: 'question_answer', value: 'Green' })],
      { mappings: new Map(), refs: new Map(), files: new Map() },
    );
    expect(ctx.answers.get('gh:source')?.prepared).toEqual({
      kind: 'value',
      value: 'Green',
      source: 'user_answer',
      factIds: [],
    });
    expect(buildFillPlan(schema, ctx).ops).toEqual([
      expect.objectContaining({ signature: 'gh:source', sensitivity: 'S2', value: 'Green' }),
    ]);
  });
});
