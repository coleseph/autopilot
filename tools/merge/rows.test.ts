/** T-861 AC 3: only rows that both sides added are kept, and anything else stays a conflict. */
import { describe, expect, it } from 'vitest';
import { keepBothRows, MARKER_SIZE, rowName } from './rows.ts';

const m = (c: string): string => c.repeat(MARKER_SIZE);
const conflict = (main: string[], base: string[], branch: string[]): string[] => [
  `${m('<')} main`,
  ...main,
  `${m('|')} base`,
  ...base,
  m('='),
  ...branch,
  `${m('>')} branch`,
];
const merged = (...parts: (string | string[])[]): string => parts.flat().join('\n');
const INDEX = 'packages/db/src/schema/index.ts';
const name = (path: string): RegExp => {
  const found = rowName(path);
  if (found === undefined) throw new Error(`${path} is not a list`);
  return found;
};
const line = (f: string): string => `export * from './${f}.js';`;

describe('rows both sides added (T-861 AC 3)', () => {
  it("keeps both, main's first", () => {
    const text = merged(line('a'), conflict([line('main')], [], [line('mine')]), '');
    expect(keepBothRows(text, name(INDEX))).toEqual({
      text: merged(line('a'), line('main'), line('mine'), ''),
      rows: ['./main.js', './mine.js'],
    });
  });

  it.each([
    ['a line that was there was changed', conflict([line('b')], [line('a')], [line('c')])],
    ['a line that was there was removed', conflict([], [line('a')], [line('c')])],
    ['both added the same row', conflict([line('b')], [], [line('b'), line('c')])],
    ['one side added something that is not a row', conflict([line('b')], [], ['const x = 1;'])],
  ])('leaves a conflict where %s', (_why, hunk) => {
    expect(keepBothRows(merged(line('z'), hunk, ''), name(INDEX))).toBeUndefined();
  });

  it('leaves the file alone when one of its conflicts is real', () => {
    const text = merged(
      conflict([line('main')], [], [line('mine')]),
      line('a'),
      conflict([line('x')], [line('w')], [line('y')]),
    );
    expect(keepBothRows(text, name(INDEX))).toBeUndefined();
  });

  it('knows the lists by path, and no other file', () => {
    expect(rowName('docs/security/register/tables/12_platform.py')).toBeDefined();
    expect(rowName('docs/security/register/classification.py')).toBeUndefined();
    expect(rowName('packages/db/src/access.ts')).toBeUndefined();
  });
});
