import { describe, expect, it } from 'vitest';
import {
  decodeCursor,
  encodeCursor,
  InvalidCursorError,
  strengthPartsOf,
} from './application-list.js';

describe('application list helpers (T-707)', () => {
  it('turns stored match components into 0..100 parts, skipping unknowns', () => {
    expect(
      strengthPartsOf({
        requirementCoverage: { value: 0.857, note: '6/7 required' },
        seniorityFit: { value: null, note: 'unknown' },
        compFit: { value: 1.4, note: 'out of range' },
        recency: { value: 0, note: '' },
        raw: { anything: 1 },
        knockouts: [],
      }),
    ).toEqual([
      { key: 'requirementCoverage', score: 86 },
      { key: 'compFit', score: 100 },
      { key: 'recency', score: 0 },
    ]);
    expect(strengthPartsOf(null)).toEqual([]);
    expect(strengthPartsOf('x')).toEqual([]);
  });

  it('round-trips a cursor and rejects anything else', () => {
    const id = '0190f000-0000-7000-8000-000000000001';
    const stamp = '2026-12-01 00:00:00.123456+00';
    expect(decodeCursor(encodeCursor(stamp, id))).toEqual({ u: stamp, i: id });
    for (const bad of [
      '',
      'abc',
      Buffer.from('{}').toString('base64url'),
      Buffer.from(JSON.stringify({ u: 'now()', i: id })).toString('base64url'),
    ]) {
      expect(() => decodeCursor(bad)).toThrow(InvalidCursorError);
    }
  });
});
