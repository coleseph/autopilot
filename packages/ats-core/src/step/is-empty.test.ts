import { describe, expect, it } from 'vitest';
import { fileIsEmpty, groupIsEmpty, selectIsEmpty, textIsEmpty } from './is-empty.js';

describe('empty or not (T-754 AC 4)', () => {
  it('a text field is empty only with no characters, and a space is something', () => {
    expect(textIsEmpty({ value: '' })).toBe(true);
    expect(textIsEmpty({ value: ' ' })).toBe(false);
    expect(textIsEmpty({ value: 'Ada' })).toBe(false);
  });

  it('a half-typed date or number reads as an empty value and is still something', () => {
    expect(textIsEmpty({ value: '', validity: { badInput: true } })).toBe(false);
    expect(textIsEmpty({ value: '', validity: { badInput: false } })).toBe(true);
    expect(textIsEmpty({ value: '', validity: null })).toBe(true);
  });

  it('a file field is empty with no file', () => {
    expect(fileIsEmpty({ files: null })).toBe(true);
    expect(fileIsEmpty({ files: { length: 0 } })).toBe(true);
    expect(fileIsEmpty({ files: { length: 1 } })).toBe(false);
  });

  it('a group is empty only when no member is chosen', () => {
    expect(groupIsEmpty([{ checked: false }, { checked: false }])).toBe(true);
    expect(groupIsEmpty([{ checked: false }, { checked: true }])).toBe(false);
  });

  it('a select is empty on a placeholder and not on a real entry', () => {
    const options = [
      { value: '', disabled: false },
      { value: 'us', disabled: false },
      { value: 'x', disabled: true },
    ];
    expect(selectIsEmpty({ selectedIndex: -1, options })).toBe(true);
    expect(selectIsEmpty({ selectedIndex: 0, options })).toBe(true);
    expect(selectIsEmpty({ selectedIndex: 2, options })).toBe(true);
    expect(selectIsEmpty({ selectedIndex: 1, options })).toBe(false);
  });

  it('every answer is a boolean: nothing of the content comes back', () => {
    for (const r of [
      textIsEmpty({ value: 'secret' }),
      fileIsEmpty({ files: { length: 2 } }),
      groupIsEmpty([{ checked: true }]),
      selectIsEmpty({ selectedIndex: 0, options: [{ value: 'secret', disabled: false }] }),
    ])
      expect(typeof r).toBe('boolean');
  });
});
