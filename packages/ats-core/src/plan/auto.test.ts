import { describe, expect, it } from 'vitest';
import type { FormField, FormSchema } from '../form/schema.js';
import { autoPreflight, laneFormFacts, type AutoSettings } from './auto.js';
import { buildFillPlan } from './build.js';
import type { FieldAnswer, FileHandle, FillContext, MappingTrust, RefValue } from './types.js';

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
const schema = (fields: FormField[], source: 'api' | 'dom' = 'api'): FormSchema => ({
  version: 1,
  ats: 'greenhouse',
  source,
  fields,
});
const SETTINGS: AutoSettings = { useDraftedAnswers: false, schemaConfirmed: false };

function ans(trust: MappingTrust | undefined, over: Partial<FieldAnswer> = {}): FieldAnswer {
  return {
    intent: 'x',
    exact: trust === 'exact',
    ...(trust === undefined ? {} : { trust }),
    prepared: { kind: 'ref', ref: 'r', source: 'account' },
    ...over,
  };
}
const REF: RefValue = { value: 'Ada', sensitivity: 'S1', intent: 'x' };
function ctx(
  answers: [string, FieldAnswer][],
  refs: [string, RefValue][] = [['r', REF]],
  files: [string, FileHandle][] = [],
): FillContext {
  return { answers: new Map(answers), refs: new Map(refs), files: new Map(files) };
}
function run(s: FormSchema, c: FillContext, settings = SETTINGS) {
  return autoPreflight(s, c, buildFillPlan(s, c), settings);
}
function reasons(r: ReturnType<typeof run>) {
  return r.ok ? [] : r.reasons;
}

const NAME = field({ key: 'first_name', family: 'text', required: true });

describe('autoPreflight', () => {
  it('passes a plan whose required answers are exact or trusted', () => {
    for (const t of ['exact', 'trusted'] as const) {
      const r = run(schema([NAME]), ctx([['sig:first_name', ans(t)]]));
      expect(r.ok).toBe(true);
    }
  });

  it('blocks needs-you items', () => {
    expect(reasons(run(schema([NAME]), ctx([])))).toContain('needs_you_items');
  });

  it('blocks a suggested trust on a required field, and a missing trust fails closed', () => {
    expect(reasons(run(schema([NAME]), ctx([['sig:first_name', ans('suggested')]])))).toEqual([
      'untrusted_required',
    ]);
    expect(reasons(run(schema([NAME]), ctx([['sig:first_name', ans(undefined)]])))).toEqual([
      'untrusted_required',
    ]);
  });

  it('drops an optional suggested field instead of filling it', () => {
    const opt = field({ key: 'nickname', family: 'text' });
    const r = run(
      schema([NAME, opt]),
      ctx([
        ['sig:first_name', ans('exact')],
        ['sig:nickname', ans('suggested')],
      ]),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.plan.ops.map((o) => o.signature)).toEqual(['sig:first_name']);
      expect(r.plan.skipped).toContainEqual({
        signature: 'sig:nickname',
        reason: 'auto_unconfirmed_mapping',
      });
    }
  });

  it('blocks an S3 value unless its mapping is exact', () => {
    const gender = field({
      key: 'gender',
      family: 'single',
      section: 'eeoc',
      sensitivity: 'S3',
      options: [{ label: 'Decline', value: '4' }],
    });
    const s3: RefValue = { value: 'Decline', sensitivity: 'S3', intent: 'eeo_gender' };
    const a = (trust: MappingTrust) =>
      ans(trust, {
        intent: 'eeo_gender',
        exact: true,
        prepared: { kind: 'ref', ref: 'r', source: 'account' },
      });
    expect(
      reasons(run(schema([gender]), ctx([['sig:gender', a('trusted')]], [['r', s3]]))),
    ).toContain('s3_not_exact');
    expect(run(schema([gender]), ctx([['sig:gender', a('exact')]], [['r', s3]])).ok).toBe(true);
  });

  it('needs the drafted-answers setting for a composed answer', () => {
    const essay = field({ key: 'why', family: 'long_text', required: true });
    const composed = ans('exact', {
      prepared: { kind: 'value', value: 'Because.', source: 'composed', factIds: ['f1'] },
    });
    const c = ctx([['sig:why', composed]]);
    expect(reasons(run(schema([essay]), c))).toEqual(['composed_needs_review']);
    expect(run(schema([essay]), c, { ...SETTINGS, useDraftedAnswers: true }).ok).toBe(true);
  });

  it('blocks a file over 10 MB', () => {
    const cv = field({ key: 'resume', family: 'file', required: true });
    const file = (size: number): FileHandle => ({
      fileId: 'f',
      name: 'cv.pdf',
      mimeType: 'application/pdf',
      size,
    });
    const a = ans('exact', { prepared: { kind: 'ref', ref: 'f', source: 'account' } });
    const ok = run(schema([cv]), ctx([['sig:resume', a]], [], [['f', file(1000)]]));
    expect(ok.ok).toBe(true);
    const big = run(schema([cv]), ctx([['sig:resume', a]], [], [['f', file(11 * 1024 * 1024)]]));
    expect(reasons(big)).toEqual(['file_missing']);
  });

  it('blocks unsupported and duplicate fields', () => {
    const odd = field({ key: 'widget', family: 'unsupported' });
    expect(reasons(run(schema([NAME, odd]), ctx([['sig:first_name', ans('exact')]])))).toContain(
      'unsupported_field',
    );
    const dup = field({ key: 'twin', family: 'text', locator: { duplicate: true } as never });
    expect(reasons(run(schema([NAME, dup]), ctx([['sig:first_name', ans('exact')]])))).toContain(
      'unsupported_field',
    );
  });

  it('blocks an unconfirmed DOM schema', () => {
    const c = ctx([['sig:first_name', ans('exact')]]);
    expect(reasons(run(schema([NAME], 'dom'), c))).toEqual(['schema_unverified']);
    expect(run(schema([NAME], 'dom'), c, { ...SETTINGS, schemaConfirmed: true }).ok).toBe(true);
  });

  it('reports every failing reason at once', () => {
    const odd = field({ key: 'widget', family: 'unsupported' });
    const r = run(schema([NAME, odd], 'dom'), ctx([]));
    expect(reasons(r)).toEqual(['needs_you_items', 'unsupported_field', 'schema_unverified']);
  });
});

describe('laneFormFacts', () => {
  it('counts unanswered required fields and required fields with an untrusted mapping', () => {
    const a = field({ key: 'a', family: 'text', required: true });
    const b = field({ key: 'b', family: 'text', required: true });
    const c = field({ key: 'c', family: 'text', required: true });
    const s = schema([a, b, c]);
    const cx = ctx([
      ['sig:a', ans('exact')],
      ['sig:b', ans('suggested')],
    ]);
    const facts = laneFormFacts(s, cx, buildFillPlan(s, cx));
    expect(facts).toEqual({
      unknownRequiredFields: 1,
      untrustedRequiredFields: 1,
      minRequiredConfidence: null,
    });
  });
});
