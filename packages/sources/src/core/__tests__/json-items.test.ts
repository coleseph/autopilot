/**
 * T-825: the splitter that hands out the postings of a JSON list one at a time, so a board of
 * 40 MB is never held whole.
 */
import { describe, expect, it } from 'vitest';
import { ITEM_MAX_BYTES, JsonItemSplitter, JsonListError } from '../json-items.js';

function split(
  body: string,
  key: string | null,
  size: number,
): { items: unknown[]; error?: unknown } {
  const items: unknown[] = [];
  const s = new JsonItemSplitter(key, (json) => items.push(JSON.parse(json.toString('utf8'))));
  const bytes = Buffer.from(body, 'utf8');
  for (let i = 0; i < bytes.length; i += size) s.push(bytes.subarray(i, i + size));
  try {
    s.finish();
  } catch (error) {
    return { items, error };
  }
  return { items };
}

const BODY = JSON.stringify({
  meta: { jobs: [1, 2], note: '[ "not the list" ]' },
  jobs: [
    { id: 1, text: 'quote " and \\ and ] and } and é 😀', nested: { a: [1, { b: '}' }] } },
    { id: 2, text: 'second' },
    7,
    'a, b',
  ],
  after: { jobs: [9] },
});

describe('the list splitter', () => {
  it.each([1, 2, 3, 7, 64, 100_000])(
    'T-825 AC 1: finds the list under its key in chunks of %i bytes',
    (size) => {
      const { items, error } = split(BODY, 'jobs', size);
      expect(error).toBeUndefined();
      expect(items).toEqual([
        { id: 1, text: 'quote " and \\ and ] and } and é 😀', nested: { a: [1, { b: '}' }] } },
        { id: 2, text: 'second' },
        7,
        'a, b',
      ]);
    },
  );

  it('T-825 AC 1: reads a body that is the list itself, with whitespace between postings', () => {
    const { items, error } = split('  [ {"a":1} ,\n {"a":2}\t]  ', null, 3);
    expect(error).toBeUndefined();
    expect(items).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('T-825 AC 1: an empty list is a list with no postings', () => {
    expect(split('{"jobs":[]}', 'jobs', 4)).toEqual({ items: [] });
    expect(split('[]', null, 1)).toEqual({ items: [] });
  });

  it('T-825 AC 2: a body that stops before the list closes is an error, never a short list', () => {
    const cut = BODY.slice(0, BODY.indexOf('second'));
    const { error } = split(cut, 'jobs', 5);
    expect(error).toBeInstanceOf(JsonListError);
  });

  it('T-825 AC 2: a body without the list is an error', () => {
    expect(split('{"other":[1]}', 'jobs', 5).error).toBeInstanceOf(JsonListError);
    expect(split('<html>nope</html>', null, 5).error).toBeInstanceOf(JsonListError);
    expect(split('{"jobs":{}}', 'jobs', 5).error).toBeInstanceOf(JsonListError);
  });

  it('T-825 AC 3: one posting that never closes is refused at the item limit', () => {
    const s = new JsonItemSplitter(null, () => undefined);
    s.push(Buffer.from('[{"a":"'));
    const block = Buffer.alloc(1024 * 1024, 'x');
    expect(() => {
      for (let i = 0; i <= ITEM_MAX_BYTES / block.length; i++) s.push(block);
    }).toThrow(JsonListError);
  });
});
