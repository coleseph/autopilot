/** T-745 part 2: the guard sees an edit box that no longer matches the text it loaded with. */
import { describe, expect, it } from 'vitest';
import { hasUnsavedEdit, submitVerdict } from './unsaved-edit-guard.js';

const root = (boxes: { value: string; defaultValue: string }[]) =>
  ({ querySelectorAll: () => boxes }) as unknown as ParentNode;

describe('unsaved edit guard (T-745 part 2)', () => {
  it('is clean when every box still holds the text it loaded with', () => {
    expect(hasUnsavedEdit(root([{ value: 'a', defaultValue: 'a' }]))).toBe(false);
    expect(hasUnsavedEdit(root([]))).toBe(false);
  });

  it('warns when any box was changed', () => {
    expect(
      hasUnsavedEdit(
        root([
          { value: 'a', defaultValue: 'a' },
          { value: 'b!', defaultValue: 'b' },
        ]),
      ),
    ).toBe(true);
  });

  it('lets the form that holds the changed box save, and refuses any other form', () => {
    const changed = root([{ value: 'b!', defaultValue: 'b' }]);
    const other = root([]);
    expect(submitVerdict(changed, changed)).toBe('save');
    expect(submitVerdict(other, changed)).toBe('block');
    expect(submitVerdict(other, root([]))).toBe('allow');
  });
});
