import { describe, expect, it } from 'vitest';
import { encodeCursor, pageRequest, toPage } from '../src/routing/paging';

describe('list paging (T-727)', () => {
  it('starts at the top with the default page size', () => {
    expect(pageRequest(undefined)).toEqual({ limit: 50, offset: 0 });
    expect(pageRequest({ limit: 100 })).toEqual({ limit: 100, offset: 0 });
  });

  it('trims the extra row and hands back a cursor only when there was one', () => {
    const page = { limit: 2, offset: 0 };
    const first = toPage([1, 2, 3], page);
    expect(first.items).toEqual([1, 2]);
    expect(first.nextCursor).not.toBeNull();
    const next = pageRequest({ limit: 2, cursor: first.nextCursor ?? '' });
    expect(next).toEqual({ limit: 2, offset: 2 });
    expect(toPage([3], next)).toEqual({ items: [3], nextCursor: null });
    expect(toPage([], page)).toEqual({ items: [], nextCursor: null });
  });

  it('refuses a cursor that is not ours', () => {
    for (const bad of [
      '',
      'abc',
      Buffer.from('o1:-1').toString('base64url'),
      Buffer.from('o1:9999999').toString('base64url'),
      Buffer.from('x:5').toString('base64url'),
    ])
      expect(() => pageRequest({ cursor: bad }), bad).toThrow(/cursor/);
    expect(pageRequest({ cursor: encodeCursor(7) }).offset).toBe(7);
  });
});
