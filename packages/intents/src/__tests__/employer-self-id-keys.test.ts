/**
 * T-969 D12: the compiler names the self-ID fields, so in-app delivery can refuse a copy that answers one
 * by the set of keys, never by a key's name.
 */
import { describe, expect, it } from 'vitest';
import { compileNativeForm, type NativeFormDraft } from '../employer/form.js';
import { EMPLOYER_LIBRARY, EMPLOYER_LIBRARY_VERSION } from '../employer/library.js';

const draft = (selfId: boolean): NativeFormDraft => ({
  libraryVersion: EMPLOYER_LIBRARY_VERSION,
  questions: [
    {
      kind: 'library' as const,
      id: 'q1',
      intent: EMPLOYER_LIBRARY[0]?.intent ?? '',
      required: true,
    },
  ],
  selfId,
});

describe('compileNativeForm self-ID keys (T-969 D12)', () => {
  it('lists exactly the keys of the S3 self-ID fields, and none without the block', () => {
    const { schema, selfIdKeys } = compileNativeForm(draft(true));
    const s3 = schema.fields.filter((f) => f.sensitivity === 'S3').map((f) => f.key);
    expect(selfIdKeys.length).toBeGreaterThan(0);
    expect([...selfIdKeys]).toEqual(s3);
    expect(compileNativeForm(draft(false)).selfIdKeys).toEqual([]);
  });
});
