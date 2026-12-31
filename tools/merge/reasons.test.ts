/** T-887: trace reasons merge by entry, and only a real disagreement is left to a person. */
import { describe, expect, it } from 'vitest';
import { mergeReasons } from './reasons.ts';

const file = (entries: Record<string, string>): string =>
  `${JSON.stringify(Object.fromEntries(Object.entries(entries).map(([k, reason]) => [k, { reason }])), null, 2)}\n`;
const base = file({ 'T-1 AC 1': 'a', 'T-2 AC 1': 'b', 'T-3 AC 1': 'c' });

describe('mergeReasons', () => {
  it('keeps what each side added and removed, also at the end of the file', () => {
    const main = file({ 'T-1 AC 1': 'a', 'T-3 AC 1': 'c', 'T-4 AC 1': 'main' });
    const branch = file({ 'T-1 AC 1': 'a', 'T-2 AC 1': 'b', 'T-5 AC 1': 'mine' });
    expect(mergeReasons(base, main, branch)).toBe(
      file({ 'T-1 AC 1': 'a', 'T-4 AC 1': 'main', 'T-5 AC 1': 'mine' }),
    );
  });
  it('leaves a new entry below the one it was put under', () => {
    const mine = file({ 'T-1 AC 1': 'a', 'T-5 AC 1': 'mine', 'T-2 AC 1': 'b', 'T-3 AC 1': 'c' });
    const main = file({ 'T-0 AC 1': 'main', 'T-1 AC 1': 'a', 'T-3 AC 1': 'c' });
    expect(mergeReasons(base, main, mine)).toBe(
      file({ 'T-0 AC 1': 'main', 'T-1 AC 1': 'a', 'T-5 AC 1': 'mine', 'T-3 AC 1': 'c' }),
    );
  });
  it('takes a change that only one side made, or both made alike', () => {
    const one = file({ 'T-1 AC 1': 'new', 'T-2 AC 1': 'b', 'T-3 AC 1': 'c' });
    expect(mergeReasons(base, one, base)).toBe(one);
    expect(mergeReasons(base, base, one)).toBe(one);
    expect(mergeReasons(base, one, one)).toBe(one);
  });
  it('leaves a conflict where both changed one entry in different ways', () => {
    const edited = file({ 'T-1 AC 1': 'x', 'T-2 AC 1': 'b', 'T-3 AC 1': 'c' });
    const other = file({ 'T-1 AC 1': 'y', 'T-2 AC 1': 'b', 'T-3 AC 1': 'c' });
    const gone = file({ 'T-2 AC 1': 'b', 'T-3 AC 1': 'c' });
    expect(mergeReasons(base, edited, other)).toBeUndefined();
    expect(mergeReasons(base, edited, gone)).toBeUndefined();
    const same = file({ 'T-1 AC 1': 'a', 'T-9 AC 1': 'x' });
    expect(mergeReasons(base, same, same.replace('"x"', '"y"'))).toBeUndefined();
  });
  it('keeps the spaces of an entry that neither side is about', () => {
    const odd = base.replace('    "reason": "b"', '      "reason": "b"');
    const mine = file({ 'T-1 AC 1': 'a', 'T-2 AC 1': 'b', 'T-3 AC 1': 'c', 'T-5 AC 1': 'mine' });
    expect(mergeReasons(base, odd, mine)).toBe(
      mine.replace('    "reason": "b"', '      "reason": "b"'),
    );
  });
  it('reads a file without its last line break, and ends it as main does', () => {
    expect(mergeReasons(base, base, base.trimEnd())).toBe(base);
    expect(mergeReasons(base, base.trimEnd(), base)).toBe(base.trimEnd());
  });
  it('leaves a file alone that is not plain entries', () => {
    expect(mergeReasons(base, base, `${base}x\n`)).toBeUndefined();
    expect(mergeReasons(base, '[]\n', base)).toBeUndefined();
    expect(mergeReasons(base, base, '{')).toBeUndefined();
  });
});
