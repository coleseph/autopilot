/**
 * T-968 part 1. AC 1: a form made only of library questions, compiled and planned with a complete
 * profile, leaves nothing for the candidate to answer: every entry, and any subset in any order.
 * Test 6: every compiled form parses as a FormSchema, compiling is deterministic, and every custom
 * type maps to one family and answer type. Also: the wire plan never accepts `autopilot`.
 */
import {
  buildFillPlan,
  fieldShapeOf,
  fillContextFromAnswers,
  FillPlanSchema,
  FormSchemaSchema,
  type FileHandle,
  type FormField,
  type ReadyAnswerLike,
  type RefValue,
} from '@autopilot/ats-core';
import { decideAnswer } from '@autopilot/core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  compileNativeForm,
  CUSTOM_TYPES,
  EMPLOYER_LIBRARY,
  NativeFormDraftSchema,
  NATIVE_FORM_CAPS,
  previewNativeForm,
  type NativeFormDraft,
} from '../employer/index.js';
import { intentByKey } from '../taxonomy/index.js';

const libraryDraft = (intents: readonly string[], required = true): NativeFormDraft => ({
  libraryVersion: 1,
  questions: intents.map((intent, i) => ({
    kind: 'library',
    id: `q${String(i)}`,
    intent,
    required,
  })),
  selfId: false,
});

/** A synthetic candidate who has answered everything: no real person's data. */
function completeValue(field: FormField): RefValue['value'] {
  switch (field.answerType) {
    case 'yes_no':
      return field.family === 'boolean' ? true : 'Yes';
    case 'single_select':
      return field.options[0]?.label ?? '';
    case 'multi_select':
      return [field.options[0]?.label ?? ''];
    case 'number':
      return '7';
    case 'money':
      return '120000';
    case 'date':
      return '2027-02-01';
    case 'url':
      return 'https://example.test/profile';
    case 'email':
      return 'candidate@example.test';
    case 'phone':
      return '+1 555 0100';
    default:
      return 'A complete synthetic answer.';
  }
}

const RESUME: FileHandle = {
  fileId: 'file-1',
  name: 'resume.pdf',
  mimeType: 'application/pdf',
  size: 1000,
};

/** Plans a compiled form for the complete candidate, the way the candidate side does. */
function planForCompleteCandidate(fields: readonly FormField[]) {
  const answers: ReadyAnswerLike[] = [];
  const refs = new Map<string, RefValue>();
  const files = new Map<string, FileHandle>();
  for (const f of fields) {
    const def = f.knownIntent === undefined ? undefined : intentByKey(f.knownIntent);
    if (def === undefined) throw new Error(`library field without an intent: ${f.key}`);
    const ref = `ref:${def.key}`;
    const stored = { ref, confirmedAt: new Date('2026-12-01'), source: 'user' as const };
    const decision = decideAnswer({
      field: fieldShapeOf(f),
      intent: def,
      resolver: { account: { ref }, profileOverride: stored, userAnswer: stored },
      fits: () => true,
    });
    expect(decision.kind, `${def.key}: ${JSON.stringify(decision)}`).not.toBe('needs_you');
    if (decision.kind === 'stored') {
      answers.push({
        fieldSignature: f.signature,
        intentKey: def.key,
        decision: 'stored',
        source: decision.resolution.kind,
        answerRef: ref,
        value: null,
        factIds: [],
      });
      if (f.family === 'file') files.set(ref, RESUME);
      else
        refs.set(ref, { value: completeValue(f), sensitivity: def.sensitivity, intent: def.key });
    } else {
      answers.push({
        fieldSignature: f.signature,
        intentKey: def.key,
        decision: decision.kind === 'derive' ? 'derive' : 'compose_text',
        source: null,
        answerRef: null,
        value: String(completeValue(f)),
        factIds: ['fact-1'],
      });
    }
  }
  return { answers, refs, files };
}

function needsYouFor(intents: readonly string[]) {
  const { schema } = compileNativeForm(libraryDraft(intents));
  const sources = planForCompleteCandidate(schema.fields);
  const ctx = fillContextFromAnswers(schema, sources.answers, {
    mappings: new Map(),
    refs: sources.refs,
    files: sources.files,
  });
  return buildFillPlan(schema, ctx);
}

const ALL = EMPLOYER_LIBRARY.map((e) => e.intent);

describe('T-968 AC 1: library questions need nothing from a complete profile', () => {
  it.each(ALL)('%s alone', (intent) => {
    const plan = needsYouFor([intent]);
    expect(plan.needsYou).toEqual([]);
    expect(plan.complete).toBe(true);
    expect(plan.ats).toBe('autopilot');
  });

  it('every entry together', () => {
    expect(needsYouFor(ALL).needsYou).toEqual([]);
  });

  it('any subset, in any order', async () => {
    await fc.assert(
      fc.property(fc.shuffledSubarray(ALL, { minLength: 1 }), (intents) => {
        expect(needsYouFor(intents).needsYou).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });

  it('every library field carries its intent exactly', () => {
    const { schema } = compileNativeForm(libraryDraft(ALL));
    expect(schema.fields.map((f) => f.knownIntent)).toEqual(ALL);
  });
});

describe('T-968 section 3: preview marks', () => {
  it('a question is marked from_profile exactly when the complete candidate leaves it filled', () => {
    const { schema } = compileNativeForm({
      ...libraryDraft(ALL),
      questions: [
        ...libraryDraft(ALL).questions,
        { kind: 'custom', id: 'why', type: 'long_text', label: 'Why us?', required: true },
      ],
      selfId: true,
    });
    const known = schema.fields.filter((f) => f.knownIntent !== undefined);
    const sources = planForCompleteCandidate(known);
    const plan = buildFillPlan(
      schema,
      fillContextFromAnswers(schema, sources.answers, {
        mappings: new Map(),
        refs: sources.refs,
        files: sources.files,
      }),
    );
    const filled = new Set(plan.ops.map((o) => o.signature));
    const preview = previewNativeForm(schema);
    expect(preview.map((q) => q.key)).toEqual(schema.fields.map((f) => f.key));
    for (const [i, f] of schema.fields.entries())
      expect([f.key, preview[i]?.mark]).toEqual([
        f.key,
        filled.has(f.signature) ? 'from_profile' : 'asked',
      ]);
    expect(preview.filter((q) => q.mark === 'asked').map((q) => q.key)).toEqual(['custom_why']);
    expect(preview.filter((q) => q.group === 'self_id')).toHaveLength(5);
  });
});

describe('T-968 test 6: compiled forms', () => {
  const customDraft: NativeFormDraft = {
    libraryVersion: 1,
    questions: [
      { kind: 'library', id: 'a', intent: 'email', required: true },
      { kind: 'custom', id: 'b', type: 'short_text', label: 'Favourite tool?', required: false },
      {
        kind: 'custom',
        id: 'c',
        type: 'single',
        label: 'Preferred team',
        options: ['Platform', 'Product'],
        required: true,
      },
      {
        kind: 'custom',
        id: 'd',
        type: 'number',
        label: 'Team size led',
        min: 0,
        max: 500,
        required: false,
      },
    ],
    selfId: true,
  };

  it('parses as a FormSchema, with the self-ID block in the S3 sections', () => {
    const { schema, selfIdBlock } = compileNativeForm(customDraft);
    expect(FormSchemaSchema.parse(schema)).toEqual(schema);
    expect(schema).toMatchObject({ ats: 'autopilot', source: 'native' });
    expect(selfIdBlock).toBe('us-2026-1');
    const selfId = schema.fields.filter((f) => f.key.startsWith('selfid_'));
    expect(selfId).toHaveLength(5);
    for (const f of selfId) {
      expect(f.sensitivity).toBe('S3');
      expect(f.required).toBe(false);
      expect(f.options.map((o) => o.label)).toContain("I don't wish to answer");
    }
  });

  it('is deterministic: the same draft gives the same schema and hash', () => {
    const a = compileNativeForm(customDraft);
    const b = compileNativeForm(structuredClone(customDraft));
    expect(b).toEqual(a);
    expect(a.contentHash).toMatch(/^[0-9a-f]{64}$/);
    const changed = compileNativeForm({ ...customDraft, selfId: false });
    expect(changed.contentHash).not.toBe(a.contentHash);
  });

  it('maps every custom type to exactly one family and answer type', () => {
    const seen = new Map<string, string>();
    for (const type of CUSTOM_TYPES) {
      const choice = type === 'single' || type === 'multi';
      const { schema } = compileNativeForm({
        libraryVersion: 1,
        questions: [
          {
            kind: 'custom',
            id: 'x',
            type,
            label: 'A question',
            required: true,
            ...(choice ? { options: ['One', 'Two'] } : {}),
          },
        ],
        selfId: false,
      });
      const f = schema.fields[0];
      expect(f?.knownIntent).toBeUndefined();
      seen.set(type, `${f?.family ?? ''}/${f?.answerType ?? ''}`);
    }
    expect(Object.fromEntries(seen)).toEqual({
      short_text: 'text/text',
      long_text: 'long_text/long_text',
      single: 'single/single_select',
      multi: 'multi/multi_select',
      number: 'text/number',
      date: 'text/date',
      file: 'file/file',
    });
  });

  it('marks a version certifying when a question certifies the application', () => {
    expect(compileNativeForm(libraryDraft(['email'])).certifies).toBe(false);
    expect(compileNativeForm(libraryDraft(['accuracy_attestation'])).certifies).toBe(true);
    const custom = compileNativeForm({
      libraryVersion: 1,
      questions: [
        {
          kind: 'custom',
          id: 'z',
          type: 'single',
          label: 'I certify that the information I have provided is true and complete',
          options: ['Yes', 'No'],
          required: true,
        },
      ],
      selfId: false,
    });
    expect(custom.certifies).toBe(true);
  });
});

describe('T-968 drafts are checked at the boundary', () => {
  const parses = (d: unknown) => NativeFormDraftSchema.safeParse(d).success;

  it('refuses unknown library intents, repeats and bad shapes', () => {
    expect(parses(libraryDraft(['date_of_birth']))).toBe(false);
    expect(parses(libraryDraft(['email', 'email']))).toBe(false);
    expect(
      parses({
        libraryVersion: 1,
        questions: [{ kind: 'custom', id: 'a', type: 'single', label: 'Pick', required: true }],
        selfId: false,
      }),
    ).toBe(false);
    expect(
      parses({
        libraryVersion: 1,
        questions: [
          { kind: 'custom', id: 'a', type: 'short_text', label: 'x', required: true, min: 1 },
        ],
        selfId: false,
      }),
    ).toBe(false);
  });

  it('enforces the caps', () => {
    const custom = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        kind: 'custom' as const,
        id: `c${String(i)}`,
        type: 'short_text' as const,
        label: `Question ${String(i)}`,
        required: false,
      }));
    const ok = { libraryVersion: 1, questions: custom(NATIVE_FORM_CAPS.custom), selfId: true };
    expect(parses(ok)).toBe(true);
    expect(parses({ ...ok, questions: custom(NATIVE_FORM_CAPS.custom + 1) })).toBe(false);
    // Every library entry, the custom cap and the self-ID block together still fit the field cap.
    const everything = [
      ...ALL.map((intent, i) => ({
        kind: 'library',
        id: `l${String(i)}`,
        intent,
        required: false,
      })),
      ...custom(NATIVE_FORM_CAPS.custom),
    ];
    expect(everything.length + 5).toBeLessThanOrEqual(NATIVE_FORM_CAPS.fields);
    expect(parses({ libraryVersion: 1, questions: everything, selfId: true })).toBe(true);
  });
});

describe('T-968 review condition 2: autopilot never reaches a page', () => {
  it('the wire plan the extension and runner read refuses ats autopilot', () => {
    const plan = needsYouFor(['email']);
    expect(FillPlanSchema.safeParse(plan).success).toBe(false);
    expect(FillPlanSchema.safeParse({ ...plan, ats: 'greenhouse' }).success).toBe(true);
  });
});
