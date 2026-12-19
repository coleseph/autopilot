/**
 * Test profile for the Ashby fixture e2e. Reuses the Greenhouse test profile (same values, same
 * label matches) and adds what only Ashby asks: one full-name system field, a UUID-named phone
 * field, and label-keyed privacy consents.
 */
import {
  normalizeLabel,
  type FieldAnswer,
  type FillContext,
  type FormSchema,
  type PlanValue,
} from '@autopilot/ats-core';
import { contextFor as greenhouseContext } from '../../greenhouse/e2e/profile.js';

export {
  FILES,
  loadFile,
  PDF_BYTES,
  S3_VALUES,
  TYPED_VALUES,
} from '../../greenhouse/e2e/profile.js';

/** Ashby-only answers by normalized label: [intent, value, exact system intent?]. */
const EXTRA: Record<string, [string, PlanValue]> = {
  phone: ['phone', '+1 555 010 0000'],
  'i consent to the processing of my personal data for this application': ['privacy_consent', true],
  'i consent to the retention of my data for future opportunities': [
    'future_opportunities_consent',
    false,
  ],
};

export function contextFor(schema: FormSchema): FillContext {
  const base = greenhouseContext(schema);
  const answers = new Map<string, FieldAnswer>(base.answers);
  const refs = new Map(base.refs);
  for (const field of schema.fields) {
    if (field.knownIntent === 'legal_name') {
      refs.set('ref:legal_name', {
        value: 'Ada Lovelace',
        sensitivity: 'S1',
        intent: 'legal_name',
      });
      answers.set(field.signature, {
        intent: 'legal_name',
        exact: true,
        prepared: { kind: 'ref', ref: 'ref:legal_name', source: 'account' },
      });
      continue;
    }
    const extra = EXTRA[normalizeLabel(field.label)];
    if (extra === undefined || answers.has(field.signature)) continue;
    const [intent, value] = extra;
    const ref = `ref:${intent}`;
    refs.set(ref, { value, sensitivity: 'S1', intent });
    answers.set(field.signature, {
      intent,
      exact: false,
      prepared: { kind: 'ref', ref, source: 'user_answer' },
    });
  }
  return { ...base, answers, refs };
}
