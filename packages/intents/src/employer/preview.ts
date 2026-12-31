/**
 * What a candidate sees of an in-app form (T-968 section 3): the compiled questions in order, each
 * marked `from_profile` (a complete profile answers it, so nobody is asked) or `asked`. A library
 * question is always `from_profile`: its intent is exact, and employer-form.test.ts proves with
 * `buildFillPlan` that a complete profile fills every one. A custom question is always `asked`: a
 * candidate may have a saved answer that fits, but the employer cannot count on it.
 */
import type { FieldAnswerType, FormSchema } from '@autopilot/ats-core';

export interface PreviewQuestion {
  readonly key: string;
  readonly label: string;
  readonly help: string | null;
  readonly answerType: FieldAnswerType;
  readonly options: readonly string[];
  readonly required: boolean;
  readonly group: 'library' | 'custom' | 'self_id';
  readonly mark: 'from_profile' | 'asked';
}

const SELF_ID_SECTIONS: ReadonlySet<string> = new Set(['eeoc', 'demographic']);

export function previewNativeForm(schema: FormSchema): PreviewQuestion[] {
  return schema.fields.map((f) => {
    const known = f.knownIntent !== undefined;
    return {
      key: f.key,
      label: f.label,
      help: f.description ?? null,
      answerType: f.answerType,
      options: f.options.map((o) => o.label),
      required: f.required,
      group: SELF_ID_SECTIONS.has(f.section) ? 'self_id' : known ? 'library' : 'custom',
      mark: known ? 'from_profile' : 'asked',
    };
  });
}
