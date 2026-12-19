import { describe, expect, it } from 'vitest';
import type { FieldDef } from '../../src/model.js';
import { validateField } from '../../src/validate.js';
import { f } from '../../src/variants/fields.js';

const file = (filename: string, size = 10) => ({
  filename,
  contentType: 'application/pdf',
  size,
  sha256: 'x',
});
const check = (def: FieldDef, v?: string | string[], file_?: ReturnType<typeof file>) =>
  validateField(def, v, file_);

describe('validateField', () => {
  it('enforces required for text, choice and file fields', () => {
    expect(check(f({ key: 'a', label: 'A', kind: 'text', required: true }), '')).toBe(
      'This field is required',
    );
    expect(
      check(f({ key: 'a', label: 'A', kind: 'multiselect', required: true, options: ['x'] }), []),
    ).toBe('This field is required');
    expect(check(f({ key: 'a', label: 'A', kind: 'file', required: true }))).toBe(
      'This field is required',
    );
    expect(check(f({ key: 'a', label: 'A', kind: 'text' }), '')).toBeUndefined();
  });

  it('validates email, url, number, date', () => {
    expect(check(f({ key: 'a', label: 'A', kind: 'email' }), 'nope')).toBeDefined();
    expect(check(f({ key: 'a', label: 'A', kind: 'email' }), 'a@b.co')).toBeUndefined();
    expect(check(f({ key: 'a', label: 'A', kind: 'url' }), 'javascript:alert(1)')).toBeDefined();
    expect(check(f({ key: 'a', label: 'A', kind: 'number', min: 0, max: 5 }), '6')).toBe(
      'Must be at most 5',
    );
    expect(check(f({ key: 'a', label: 'A', kind: 'date' }), '01/02/2026')).toBeDefined();
  });

  it('checks patterns, lengths and choices', () => {
    expect(
      check(
        f({ key: 'a', label: 'A', kind: 'text', pattern: '^[0-9]{5}$', patternMessage: 'zip' }),
        'abc',
      ),
    ).toBe('zip');
    expect(check(f({ key: 'a', label: 'A', kind: 'text', maxLength: 3 }), 'abcd')).toBeDefined();
    expect(check(f({ key: 'a', label: 'A', kind: 'select', options: ['x', 'y'] }), 'z')).toBe(
      'Invalid choice',
    );
  });

  it('checks file type and size', () => {
    const def = f({ key: 'a', label: 'A', kind: 'file', accept: ['pdf'], maxBytes: 100 });
    expect(check(def, undefined, file('a.exe'))).toBe('File type not allowed');
    expect(check(def, undefined, file('a.pdf', 101))).toContain('exceeds');
    expect(check(def, undefined, file('a.PDF'))).toBeUndefined();
  });
});
