/** T-982 AC 1, 3, 4: the rule that decides whether a form has a place for a cover letter. */
import { describe, expect, it } from 'vitest';
import { coverSlotOf, formTakesCoverLetter } from './cover-slot.js';
import type { FormField, FormSchema } from './schema.js';

function field(over: Partial<FormField> & Pick<FormField, 'key' | 'label' | 'family'>): FormField {
  return {
    signature: `sig:${over.key}`,
    answerType: over.family === 'file' ? 'file' : 'text',
    options: [],
    required: false,
    section: 'standard',
    sensitivity: 'S1',
    ...over,
  };
}
const form = (ats: FormSchema['ats'], fields: FormField[]): FormSchema => ({
  version: 1,
  ats,
  source: 'api',
  fields,
});
const resume = field({ key: 'resume', label: 'Resume/CV', family: 'file', knownIntent: 'resume' });
const name = field({ key: 'first_name', label: 'First name', family: 'text' });

describe('coverSlotOf (T-982)', () => {
  it('T-982 AC 1: a Greenhouse cover_letter file field gets a letter, attached there', () => {
    const f = form('greenhouse', [
      resume,
      field({ key: 'cover_letter', label: 'Cover Letter', family: 'file' }),
    ]);
    expect(coverSlotOf(f)).toEqual({
      kind: 'cover_letter',
      signature: 'sig:cover_letter',
      as: 'file',
    });
  });

  it('a text field labelled cover letter (Ashby custom question): pasted as text', () => {
    const f = form('ashby', [
      resume,
      field({ key: 'q1', label: 'Cover letter', family: 'long_text', section: 'custom' }),
    ]);
    expect(coverSlotOf(f)).toEqual({ kind: 'cover_letter', signature: 'sig:q1', as: 'text' });
  });

  it('T-982 AC 1: only an additional attachments field, the letter is attached to it', () => {
    const f = form('lever', [
      resume,
      field({ key: 'att', label: 'Additional attachments', family: 'file', section: 'custom' }),
    ]);
    expect(coverSlotOf(f)).toEqual({ kind: 'attachment', signature: 'sig:att', as: 'file' });
  });

  it('T-982 AC 4: a pure rule over a form with neither (Lever basics) says no place for a letter', () => {
    const f = form('lever', [
      resume,
      name,
      field({ key: 'urls[LinkedIn]', label: 'LinkedIn', family: 'text' }),
    ]);
    expect(coverSlotOf(f)).toEqual({ kind: 'none' });
    expect(formTakesCoverLetter(f)).toBe(false);
  });

  it('the resume field and a writing sample are not places for a letter', () => {
    const f = form('greenhouse', [
      resume,
      field({ key: 'q9', label: 'Writing sample', family: 'file', section: 'custom' }),
    ]);
    expect(coverSlotOf(f).kind).toBe('none');
  });

  it('a cover letter label in an EEO section is ignored', () => {
    const f = form('greenhouse', [
      field({
        key: 'x',
        label: 'Cover letter',
        family: 'text',
        section: 'eeoc',
        sensitivity: 'S3',
      }),
    ]);
    expect(coverSlotOf(f).kind).toBe('none');
  });

  it('T-982 AC 3: no form, or one that does not parse, is unreadable so the letter is written as today', () => {
    for (const bad of [null, undefined, {}, { version: 2 }, 'x']) {
      expect(coverSlotOf(bad)).toEqual({ kind: 'unreadable' });
      expect(formTakesCoverLetter(bad)).toBe(true);
    }
  });
});
