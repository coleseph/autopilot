import { describe, expect, it } from 'vitest';
import { cutText, jsonRows } from './json-rows.js';

describe('T-824 rows sent as JSON', () => {
  it('never sends half a character, at any depth, and leaves whole ones alone', () => {
    const half = '\u{1F680}'.slice(0, 1);
    const sent = jsonRows([{ a: `x${half}`, b: [`${half}y`], c: 'ok \u{1F680}', n: 1, z: null }]);
    expect(sent).not.toMatch(/\\ud[89ab]/i);
    expect(JSON.parse(sent)).toEqual([
      { a: 'x\u{FFFD}', b: ['\u{FFFD}y'], c: 'ok \u{1F680}', n: 1, z: null },
    ]);
  });

  it('cuts before a character that does not fit whole', () => {
    expect(cutText('ab\u{1F680}c', 3)).toBe('ab');
    expect(cutText('ab\u{1F680}c', 4)).toBe('ab\u{1F680}');
    expect(cutText('abc', 8)).toBe('abc');
  });
});
