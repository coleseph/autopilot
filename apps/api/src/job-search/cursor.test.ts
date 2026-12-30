import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, filterHash, type CursorPayload } from './cursor.js';

const KEY = Buffer.alloc(32, 3);
const payload = (over: Partial<CursorPayload> = {}): CursorPayload => ({
  v: 1,
  sort: 'newest',
  key: '2026-12-01T10:00:00.123456Z',
  id: randomUUID(),
  asOf: 42,
  depth: 25,
  fh: 'a'.repeat(32),
  ...over,
});

describe('T-961 job search cursor', () => {
  it('round-trips, stays under the cursor length limit, and never carries the query text', () => {
    const p = payload({ sort: 'for_me', u: randomUUID() });
    const c = encodeCursor(p, KEY);
    expect(decodeCursor(c, KEY)).toEqual(p);
    expect(c.length).toBeLessThan(512);
    expect(Buffer.from(c.split('.')[0] ?? '', 'base64url').toString()).not.toMatch(/"q"/);
  });

  it('refuses a changed body, a changed signature, another key and a wrong shape', () => {
    const c = encodeCursor(payload(), KEY);
    const [body = '', mac = ''] = c.split('.');
    const other = Buffer.from(JSON.stringify({ ...payload(), depth: 1 })).toString('base64url');
    for (const bad of [`${other}.${mac}`, `${body}.`, `.${mac}`, body, `${c}.x`, '']) {
      expect(() => decodeCursor(bad, KEY)).toThrow(/cursor/i);
    }
    expect(() => decodeCursor(c, Buffer.alloc(32, 4))).toThrow(/cursor/i);
    // Signed by us but not a cursor: depth past the cap, an extra field, a bad filter hash.
    for (const odd of [{ depth: 1001 }, { depth: 0 }, { fh: 'zz' }, { extra: 1 }]) {
      const b = Buffer.from(JSON.stringify({ ...payload(), ...odd })).toString('base64url');
      const sig = encodeCursor(payload(), KEY).split('.')[1] ?? '';
      expect(() => decodeCursor(`${b}.${sig}`, KEY)).toThrow(/cursor/i);
    }
  });

  it('keys the search hash: it moves with the search and with the key, and never shows the text', () => {
    const h = filterHash({ q: 'secret words', sort: 'newest' }, KEY);
    expect(h).toMatch(/^[0-9a-f]{32}$/);
    expect(h).not.toContain('secret');
    expect(filterHash({ q: 'secret words', sort: 'pay' }, KEY)).not.toBe(h);
    expect(filterHash({ q: 'secret words', sort: 'newest' }, Buffer.alloc(32, 5))).not.toBe(h);
  });
});
