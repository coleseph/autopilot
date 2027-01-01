import { describe, expect, it } from 'vitest';
import { bodyFor } from './view.js';

const view = {
  answered: true,
  none: false,
  employers: [
    { name: 'Acme', answer: 'never' as const },
    { name: 'Globex', answer: 'usual' as const },
  ],
};

describe('current employer changes (T-998)', () => {
  it('adds an employer after the stored ones, trimmed', () => {
    expect(bodyFor(view, { kind: 'add', name: '  Initech ', answer: 'never' }, 'web')).toEqual({
      none: false,
      client: 'web',
      employers: [...view.employers, { name: 'Initech', answer: 'never' }],
    });
    expect(bodyFor(view, { kind: 'add', name: '  ', answer: 'never' }, 'web')).toBeUndefined();
  });

  it('refuses an eleventh employer', () => {
    const full = {
      ...view,
      employers: Array.from({ length: 10 }, (_, i) => ({
        name: `E${String(i)}`,
        answer: 'usual' as const,
      })),
    };
    expect(bodyFor(full, { kind: 'add', name: 'More', answer: 'never' }, 'web')).toBeUndefined();
  });

  it('changes or removes the row at a position, and refuses a position that is not there', () => {
    expect(bodyFor(view, { kind: 'answer', index: 0, answer: 'usual' }, 'ios')?.employers).toEqual([
      { name: 'Acme', answer: 'usual' },
      { name: 'Globex', answer: 'usual' },
    ]);
    expect(bodyFor(view, { kind: 'remove', index: 1 }, 'ios')?.employers).toEqual([
      { name: 'Acme', answer: 'never' },
    ]);
    expect(bodyFor(view, { kind: 'answer', index: 5, answer: 'usual' }, 'ios')).toBeUndefined();
    expect(bodyFor(view, { kind: 'remove', index: 5 }, 'ios')).toBeUndefined();
  });

  it('removing the last row is not a body: the person says "no employer now" instead', () => {
    const one = { ...view, employers: [{ name: 'Acme', answer: 'never' as const }] };
    expect(bodyFor(one, { kind: 'remove', index: 0 }, 'web')).toBeUndefined();
    expect(bodyFor(one, { kind: 'none' }, 'web')).toEqual({
      none: true,
      employers: [],
      client: 'web',
    });
  });
});
