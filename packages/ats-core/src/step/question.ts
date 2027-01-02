/**
 * The saved-question key of a field on screen (T-754 D7, T-956 ask once). The server sends the keys
 * of the questions this person saved an answer to; the browser computes each field's key here and
 * compares, so no label, option text or key of an unmatched question ever leaves the page.
 *
 * It is the same key T-956 stores (`form/signature.ts`, `questionKey`): the question's label and, for
 * a choice, every option in full. No vendor name is used, because a saved answer is kept per
 * question, not per form.
 */
import { questionKey } from '../form/signature.js';
import type { FieldFamily } from '../form/schema.js';
import type { StepFamily, StepField } from './layout.js';

const FAMILY: Readonly<Record<StepFamily, FieldFamily>> = {
  text: 'text',
  long_text: 'long_text',
  select: 'single',
  radio: 'single',
  checkbox: 'boolean',
  checkboxes: 'multi',
  file: 'file',
};

export function questionKeyOfStep(field: StepField): string {
  return questionKey({
    family: FAMILY[field.family],
    label: field.label,
    options: field.choices.map((c) => c.label),
  });
}
